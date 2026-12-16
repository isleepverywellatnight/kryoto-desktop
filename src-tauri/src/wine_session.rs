//! Clean per-prefix `wineserver` shutdown for Wine/GPTK game sessions.
//!
//! Killing or losing the game PID alone often leaves detached Wine helper
//! daemons (`services.exe`, `winedevice.exe`, `plugplay.exe`) and `wineserver`
//! running in the background. Keeping cleanup scoped strictly to Kryoto-owned
//! prefixes guarantees `~/.wine` and external wrappers are never touched.

use crate::launch::{self, LaunchPlan};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
pub struct WineSession {
    prefix: PathBuf,
    server: PathBuf,
    game_root: PathBuf,
    env: Vec<(String, String)>,
}

impl WineSession {
    /// Prepare cleanup tracking for a Wine/GPTK launch inside `owned_prefixes`.
    /// Clears stale background services if the prefix was already initialized
    /// and no process from `game_root` is currently active.
    pub fn prepare(
        plan: &LaunchPlan,
        tool: Option<&Path>,
        owned_prefixes: &Path,
        game_root: &Path,
    ) -> Result<Option<Self>, String> {
        let Some(tool) = tool.filter(|t| matches!(crate::compat::kind_of(t), "wine" | "gptk")) else {
            return Ok(None);
        };
        let Some(prefix) = owned_prefix(plan, owned_prefixes) else {
            return Ok(None);
        };
        let Some(server) = matching_wineserver(plan, tool) else {
            return Ok(None);
        };
        let session = Self {
            game_root: game_root.canonicalize().unwrap_or_else(|_| game_root.to_path_buf()),
            prefix,
            server,
            env: plan.env.clone(),
        };
        if session.prefix.join("system.reg").is_file() {
            if session.in_use() {
                return Err("This game still has a process running inside its compatibility prefix. Close it before launching again.".into());
            }
            session.shutdown();
        }
        Ok(Some(session))
    }

    /// Shut down prefix helper daemons once the game process has exited.
    pub fn cleanup(&self) {
        if !self.in_use() {
            self.shutdown();
        }
    }

    fn in_use(&self) -> bool {
        crate::handoff::find_in_folder(&self.game_root, 0, &HashSet::new()).is_some()
    }

    fn shutdown(&self) {
        let mut cmd = Command::new(&self.server);
        launch::clean_appimage_env(&mut cmd);
        cmd.envs(self.env.iter().map(|(k, v)| (k, v)))
            .env("WINEPREFIX", &self.prefix)
            .arg("-k")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let Ok(mut child) = cmd.spawn() else {
            return;
        };
        let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(25)),
                Err(_) => return,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn owned_prefix(plan: &LaunchPlan, owned_prefixes: &Path) -> Option<PathBuf> {
    let raw = plan
        .env
        .iter()
        .find(|(k, _)| k == "WINEPREFIX")
        .map(|(_, v)| PathBuf::from(v))?;
    let owned = owned_prefixes.canonicalize().unwrap_or_else(|_| owned_prefixes.to_path_buf());
    let resolved = raw.canonicalize().unwrap_or(raw);
    resolved.starts_with(&owned).then_some(resolved)
}

fn matching_wineserver(plan: &LaunchPlan, tool: &Path) -> Option<PathBuf> {
    plan.env
        .iter()
        .find(|(k, _)| k == "WINESERVER")
        .map(|(_, v)| PathBuf::from(v))
        .or_else(|| tool.parent().map(|bin| bin.join("wineserver")))
        .filter(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_plan(prefix: &Path) -> LaunchPlan {
        LaunchPlan {
            program: PathBuf::from("/tmp/wine"),
            lead_args: Vec::new(),
            exe: PathBuf::from("/tmp/game/game.exe"),
            cwd: PathBuf::from("/tmp/game"),
            game_args: String::new(),
            env: vec![("WINEPREFIX".into(), prefix.to_string_lossy().into_owned())],
        }
    }

    #[test]
    fn skips_external_prefixes_and_crossover_or_proton() {
        let root = std::env::temp_dir().join(format!("kryoto-wine-sess-skip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let owned = root.join("prefixes");
        let ext_pfx = root.join("external");
        let game_dir = root.join("game");
        let bin = root.join("wine/bin");
        std::fs::create_dir_all(&owned).unwrap();
        std::fs::create_dir_all(&ext_pfx).unwrap();
        std::fs::create_dir_all(&game_dir).unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        let wine = bin.join("wine");
        let server = bin.join("wineserver");
        std::fs::write(&wine, "#!/bin/sh\n").unwrap();
        std::fs::write(&server, "#!/bin/sh\n").unwrap();

        // External prefix is ignored even for Wine.
        assert!(WineSession::prepare(&test_plan(&ext_pfx), Some(&wine), &owned, &game_dir).unwrap().is_none());

        // CrossOver / Proton are skipped even for an owned prefix.
        let owned_pfx = owned.join("my-game");
        std::fs::create_dir_all(&owned_pfx).unwrap();
        assert!(
            WineSession::prepare(
                &test_plan(&owned_pfx),
                Some(Path::new("/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/bin/wine")),
                &owned,
                &game_dir
            )
            .unwrap()
            .is_none()
        );
        assert!(
            WineSession::prepare(&test_plan(&owned_pfx), Some(Path::new("/opt/GE-Proton/proton")), &owned, &game_dir)
                .unwrap()
                .is_none()
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn invokes_matching_wineserver_k_for_owned_prefix() {
        use std::os::unix::fs::PermissionsExt;

        let root = std::env::temp_dir().join(format!("kryoto-wine-sess-kill-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let owned = root.join("prefixes");
        let pfx = owned.join("demo");
        let game_dir = root.join("game");
        let bin = root.join("wine/bin");
        let marker = root.join("ran.txt");
        std::fs::create_dir_all(&pfx).unwrap();
        std::fs::create_dir_all(&game_dir).unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(pfx.join("system.reg"), b"reg").unwrap();
        let wine = bin.join("wine");
        let server = bin.join("wineserver");
        std::fs::write(&wine, "#!/bin/sh\n").unwrap();
        std::fs::write(&server, format!("#!/bin/sh\necho \"$WINEPREFIX:$1\" >> \"{}\"\n", marker.display())).unwrap();
        std::fs::set_permissions(&server, std::fs::Permissions::from_mode(0o755)).unwrap();

        let sess = WineSession::prepare(&test_plan(&pfx), Some(&wine), &owned, &game_dir)
            .unwrap()
            .expect("owned prefix should create a session");
        sess.cleanup();

        let log = std::fs::read_to_string(&marker).unwrap();
        let lines: Vec<_> = log.lines().collect();
        // Once on prepare (existing system.reg), once on cleanup.
        assert_eq!(lines.len(), 2, "{log}");
        assert!(lines[0].ends_with(":-k"));
        assert!(lines[1].ends_with(":-k"));

        let _ = std::fs::remove_dir_all(&root);
    }
}
