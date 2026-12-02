//! Shallow history, bisect and interactive rebase from electron/git/git.ts.
//! Error messages are kept identical: the UI and the golden write scenarios depend on them.
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{op_state, rebase_preview, GitRunner, RunOpts};
use crate::error::{AppError, Result};

fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.to_owned())
}

async fn git_path(git: &GitRunner, cwd: &Path, name: &str) -> Result<PathBuf> {
    let out = git
        .run(cwd, &["rev-parse", "--git-path", name], RunOpts::default())
        .await?;
    Ok(cwd.join(out.trim()))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ShallowInfo {
    pub shallow: bool,
}

pub async fn shallow_info(git: &GitRunner, cwd: &Path) -> Result<ShallowInfo> {
    let out = git
        .run(
            cwd,
            &["rev-parse", "--is-shallow-repository"],
            RunOpts::default(),
        )
        .await?;
    Ok(ShallowInfo {
        shallow: out.trim() == "true",
    })
}

/// `depth` = fetch that many more commits of history; None = fetch all of it.
pub async fn deepen(git: &GitRunner, cwd: &Path, depth: Option<i64>) -> Result<String> {
    if let Some(d) = depth {
        if !(1..=1_000_000).contains(&d) {
            return Err(invalid("Enter a whole number of commits."));
        }
    }
    if !shallow_info(git, cwd).await?.shallow {
        return Err(invalid("This repository already has its full history."));
    }
    let flag = match depth {
        Some(d) => format!("--deepen={d}"),
        None => "--unshallow".to_owned(),
    };
    git.run(cwd, &["fetch", &flag], RunOpts::default()).await
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BisectState {
    pub bad: Option<String>,
    pub good: Vec<String>,
    pub skipped: Vec<String>,
    pub current: String,
    /// Commits that may still be the first bad one (None until one good and one bad are known).
    pub remaining: Option<usize>,
    /// The first bad commit, once Git has narrowed it down.
    pub culprit: Option<String>,
}

pub async fn bisect_state(git: &GitRunner, cwd: &Path) -> Result<Option<BisectState>> {
    if !git_path(git, cwd, "BISECT_START").await?.exists() {
        return Ok(None);
    }
    let refs = git
        .run(
            cwd,
            &[
                "for-each-ref",
                "--format=%(refname) %(objectname)",
                "refs/bisect/",
            ],
            RunOpts::default(),
        )
        .await?;
    let (mut bad, mut good, mut skipped) = (None, Vec::new(), Vec::new());
    for line in refs.lines() {
        let Some((name, hash)) = line.split_once(' ') else {
            continue;
        };
        if name == "refs/bisect/bad" {
            bad = Some(hash.to_owned());
        } else if name.starts_with("refs/bisect/good-") {
            good.push(hash.to_owned());
        } else if name.starts_with("refs/bisect/skip-") {
            skipped.push(hash.to_owned());
        }
    }
    let current = git
        .run(cwd, &["rev-parse", "HEAD"], RunOpts::default())
        .await?
        .trim()
        .to_owned();
    let (mut remaining, mut culprit) = (None, None);
    if let (Some(b), false) = (&bad, good.is_empty()) {
        let mut args = vec!["rev-list", b.as_str(), "--not"];
        args.extend(good.iter().map(String::as_str));
        args.push("--");
        let out = git.run(cwd, &args, RunOpts::default()).await?;
        let left: Vec<&str> = out.lines().filter(|l| !l.is_empty()).collect();
        remaining = Some(
            left.iter()
                .filter(|h| !skipped.iter().any(|s| s == *h))
                .count(),
        );
        if left.len() == 1 {
            culprit = Some(left[0].to_owned());
        }
    }
    Ok(Some(BisectState {
        bad,
        good,
        skipped,
        current,
        remaining,
        culprit,
    }))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BisectAction {
    Start,
    Good,
    Bad,
    Skip,
    Reset,
}

pub async fn bisect_action(
    git: &GitRunner,
    cwd: &Path,
    action: BisectAction,
    first: Option<&str>,
    second: Option<&str>,
) -> Result<String> {
    if action == BisectAction::Reset {
        return git.run(cwd, &["bisect", "reset"], RunOpts::default()).await;
    }
    let active = bisect_state(git, cwd).await?.is_some();
    if action == BisectAction::Start {
        let bad = first.unwrap_or("");
        let good = second.unwrap_or("");
        super::not_option("commit", bad)?;
        super::not_option("commit", good)?;
        if active {
            return Err(invalid("A bisect is already in progress."));
        }
        if op_state(git, cwd).await?.is_some() {
            return Err(invalid("Finish the current Git operation first."));
        }
        return git
            .run(
                cwd,
                &["bisect", "start", bad, good, "--"],
                RunOpts::default(),
            )
            .await;
    }
    if !active {
        return Err(invalid("No bisect is in progress."));
    }
    let verb = match action {
        BisectAction::Good => "good",
        BisectAction::Bad => "bad",
        _ => "skip",
    };
    let mut args = vec!["bisect", verb];
    if let Some(hash) = first {
        super::not_option("commit", hash)?;
        args.push(hash);
    }
    git.run(cwd, &args, RunOpts::default()).await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RebaseAction {
    Pick,
    Reword,
    Squash,
    Fixup,
    Drop,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct RebaseStep {
    pub hash: String,
    pub action: RebaseAction,
    #[serde(default)]
    pub message: Option<String>,
}

fn shell_quote(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    format!("'{}'", text.replace('\'', "'\\''"))
}

/// Run the plan made in the rebase planner. The range is checked again so a plan made for another
/// HEAD never runs. Reword uses `exec git commit --amend -F <file>`, so no editor is ever opened.
pub async fn rebase_interactive(
    git: &GitRunner,
    cwd: &Path,
    base: &str,
    head: &str,
    steps: &[RebaseStep],
) -> Result<String> {
    let plan = rebase_preview(git, cwd, base).await?;
    if plan.head != head {
        return Err(invalid(
            "The branch changed since the plan was made. Review it again.",
        ));
    }
    let unique: std::collections::HashSet<&str> = steps.iter().map(|s| s.hash.as_str()).collect();
    if steps.len() != plan.commits.len()
        || unique.len() != steps.len()
        || !steps
            .iter()
            .all(|s| plan.commits.iter().any(|c| c.hash == s.hash))
    {
        return Err(invalid(
            "The plan must list every commit in the range exactly once.",
        ));
    }
    let first_kept = steps.iter().find(|s| s.action != RebaseAction::Drop);
    if matches!(
        first_kept.map(|s| s.action),
        None | Some(RebaseAction::Squash) | Some(RebaseAction::Fixup)
    ) {
        return Err(invalid(
            "Keep at least one commit, and start with Pick or Reword before Squash or Fixup.",
        ));
    }
    if steps.iter().any(|s| {
        s.action == RebaseAction::Reword
            && s.message
                .as_deref()
                .is_none_or(|m| m.trim().is_empty() || m.contains('\0'))
    }) {
        return Err(invalid("Enter a message for every reworded commit."));
    }
    let dir = git_path(git, cwd, "gitverse-rebase").await?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    let mut todo = Vec::new();
    for (index, step) in steps.iter().enumerate() {
        let verb = match step.action {
            RebaseAction::Pick | RebaseAction::Reword => "pick",
            RebaseAction::Squash => "squash",
            RebaseAction::Fixup => "fixup",
            RebaseAction::Drop => "drop",
        };
        todo.push(format!("{verb} {}", step.hash));
        if step.action == RebaseAction::Reword {
            let file = dir.join(format!("message-{index}"));
            std::fs::write(
                &file,
                format!("{}\n", step.message.as_deref().unwrap_or("").trim()),
            )?;
            todo.push(format!(
                "exec git commit --amend --allow-empty --no-verify --cleanup=whitespace -F {}",
                shell_quote(&file)
            ));
        }
    }
    let todo_file = dir.join("todo");
    std::fs::write(&todo_file, todo.join("\n") + "\n")?;
    let editor = format!("cp {}", shell_quote(&todo_file));
    let out = git
        .run(
            cwd,
            &["rebase", "-i", "--no-autosquash", base],
            RunOpts::default()
                .env("GIT_SEQUENCE_EDITOR", &editor)
                .env("GIT_EDITOR", "true"),
        )
        .await?;
    if op_state(git, cwd).await?.is_none() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    Ok(out)
}
