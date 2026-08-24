# envman

`envman` manages per-project `.env` profiles under `~/.config/envman`.

## Usage

Add a profile from a specific file:

```sh
envman add .env.example
```

Add a profile by choosing from local `.env*` files:

```sh
envman add
```

Activate a stored profile:

```sh
envman prod
```

This activates the stored `.env.prod` profile. For example, `envman dev` activates
`.env.dev`. The command fails if the matching profile has not been added.

To choose a stored profile interactively instead, run:

```sh
envman
```

Use the arrow keys to choose a profile, Enter to activate it, or Esc to cancel.

Remove a stored profile:

```sh
envman remove
```

Delete env backups created by activation:

```sh
envman clean
```

The project key is the current git repo name. Outside git repositories, it is the current folder name.

For git worktrees, all worktrees for the same repository share the same stored profiles. The active profile is tracked per worktree, so different worktrees can keep different `.env` selections.

When a profile is activated, it is copied to `.env` in the current folder. If `.env` already exists, `envman` writes a timestamped backup before replacing it.

## License

MIT
