# Claude File - full system edition (hidden)

This branch holds the **full system** (deep system access) edition of Claude File. It is kept off the
main branch and the releases on purpose - it is not meant to be found by browsing.

It asks Windows for administrator permission every time it starts, keeps every Dangerous setting on
with no way to switch them off, and has no red warning band. It updates from its own channel
(`version.json` on this branch), separate from the normal app. **It can break your PC.**

Install command (PowerShell):

```powershell
irm https://raw.githubusercontent.com/DemianSu/Claude-file/full-system/deep-system-access.ps1 | iex
```

- `deep-system-access.ps1` - the install command above (downloads the normal installer and runs it in full-system mode)
- `ClaudeFile-FullSystem.exe` - the full system program (a build with the `full-system` feature)
- `version.json` - the full system update channel the app checks at every start
