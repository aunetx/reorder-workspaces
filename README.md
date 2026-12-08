# Reorder Workspaces

A GNOME Shell extension to reorder the workspaces directly from the overview: press a workspace thumbnail at the top of the overview, drag it where you want, and drop it — the workspaces are reordered, the windows stay where they are.

Supports GNOME Shell 45–50.

> **Note**: this extension is entirely vibecoded. It is a test made for personal use only, and is not intended to be released on extensions.gnome.org.\
> **Please**, you can fork it, modify it all you want, but DO NOT release it to extensions.gnome.org or make posts with it.

## Features

- **Drag and drop reordering** — press anywhere in the workspace thumbnails in the overview, drag to the new position and release, with the workspace following the cursor
- **Smooth animations** — on drop, the dragged workspace and the whole strip slide into place, the active workspace border follows its thumbnail, and the backdrop fades in and out
- **Workspaces only** — window clones in the thumbnails cannot be dragged away, but windows can still be dropped onto the strip to move them to a workspace, as usual
- **Insertion indicator** — a placeholder shows where the workspace will land while dragging (can be disabled)
- **Nothing else changes** — only the order of the workspaces is affected, the windows are left untouched
- **Works with dynamic workspaces** — reordering uses the workspace manager, so it behaves exactly like the shell expects, and the trailing empty workspace is recreated when needed

## Settings

- **Show insertion indicator** — highlight where the dragged workspace will land
- **Dragged backdrop opacity** — opacity of the backdrop behind the dragged thumbnail, from 0 (none) to 1 (opaque)
- **Lock the last workspace** — prevent the trailing workspace from being dragged (enabled by default)
- **Fix workspace indicators after login** — recreate the workspace indicator dots when they break on login (enabled by default)

## Install

You need `git`, `make`, and GLib's tools (`glib-compile-schemas`).

```bash
git clone https://github.com/aunetx/reorder-workspaces.git
cd reorder-workspaces
make user-install
```

Then log out and back in, and enable the extension:

```bash
gnome-extensions enable reorder-workspaces@aunetx
```

## Usage

Open the overview, press the thumbnail of the workspace you want to move at the top of the screen, drag it between the other thumbnails until the insertion indicator sits where you want it, and release. A simple click still switches to the workspace, as usual.

## Development

- `make pack` — build the installable zip
- `make install` — build and install for the current user
- `make test-prefs` — open the preferences of an installed build
- `make test-shell` / `make test-shell-session` — run the extension in a nested GNOME Shell
- `make remove` — remove the installed extension
- `make clean` — remove the build artifacts

## License

This project is licensed under the GPL-3.0 license — see [LICENSE](LICENSE) for details.
