NAME = reorder-workspaces
UUID := $(shell sed -n 's/.*"uuid"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' metadata.json)
BUILD_DIR = build
ZIP = $(BUILD_DIR)/$(UUID).shell-extension.zip
SCHEMA = schemas/org.gnome.shell.extensions.$(NAME).gschema.xml

SRC_EXTRAS = $(filter-out extension.js prefs.js stylesheet.css,$(notdir $(wildcard src/*)))

ifeq ($(UUID),)
$(error Could not read "uuid" from metadata.json)
endif

# Nested session: GNOME 49+ runs inside mutter-devkit, older versions use --nested
SHELL_VERSION := $(shell gnome-shell --version 2>/dev/null | sed 's/[^0-9]*\([0-9]*\).*/\1/')
SHELL_ARGS ?= $(shell [ "$(SHELL_VERSION)" -ge 49 ] 2>/dev/null && echo --devkit || echo --nested --wayland)

.DEFAULT_GOAL := pack
.PHONY: pack user-install install test-prefs test-shell test-shell-session remove clean


pack:
	glib-compile-schemas --strict schemas
	mkdir -p $(BUILD_DIR)
	sed -E -z '$(METADATA_FILTER)' metadata.json > $(BUILD_DIR)/metadata.json
	cd src && gnome-extensions pack --force --out-dir=../$(BUILD_DIR) \
		--schema=../$(SCHEMA) \
		--extra-source=../$(BUILD_DIR)/metadata.json \
		--extra-source=../LICENSE \
		$(foreach entry,$(SRC_EXTRAS),--extra-source=./$(entry))


# GNOME replaces an installed version that extensions.gnome.org doesn't know with the released one,
# but leaves an extension without a version alone
user-install: METADATA_FILTER = s/,[[:space:]]*"version"[[:space:]]*:[[:space:]]*[0-9]+//; s/"version"[[:space:]]*:[[:space:]]*[0-9]+[[:space:]]*,[[:space:]]*//
user-install: pack
	# Wipe the installed extension, so that a stale compiled schema cannot
	# survive a --force reinstall
	rm -rf "$${XDG_DATA_HOME:-$$HOME/.local/share}/gnome-shell/extensions/$(UUID)"
	rm -rf "$${XDG_DATA_HOME:-$$HOME/.local/share}/gnome-shell/extension-updates/$(UUID)"
	gnome-extensions install --force $(ZIP)

install: user-install


test-prefs: user-install
	gnome-extensions prefs $(UUID)


TEST_SHELL_MODE ?= auto
test-shell: pack
	sh scripts/test-shell.sh "$(UUID)" "$(ZIP)" "$(TEST_SHELL_MODE)"


test-shell-session: install
	dbus-run-session -- sh scripts/test-shell-session.sh $(UUID) $(SHELL_ARGS)


remove:
	rm -rf "$${XDG_DATA_HOME:-$$HOME/.local/share}/gnome-shell/extensions/$(UUID)"


clean:
	rm -rf $(BUILD_DIR) schemas/gschemas.compiled
