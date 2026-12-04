NAME = reorder-workspaces
UUID := $(shell sed -n 's/.*"uuid"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' metadata.json)
BUILD_DIR = build
ZIP = $(BUILD_DIR)/$(UUID).shell-extension.zip
SCHEMA = schemas/org.gnome.shell.extensions.$(NAME).gschema.xml

ifeq ($(UUID),)
$(error Could not read "uuid" from metadata.json)
endif

.DEFAULT_GOAL := pack
.PHONY: pack user-install install test-prefs remove clean


pack:
	glib-compile-schemas --strict schemas
	mkdir -p $(BUILD_DIR)
	sed -E -z '$(METADATA_FILTER)' metadata.json > $(BUILD_DIR)/metadata.json
	cd src && gnome-extensions pack --force --out-dir=../$(BUILD_DIR) \
		--schema=../$(SCHEMA) \
		--extra-source=../$(BUILD_DIR)/metadata.json \
		--extra-source=../LICENSE


# GNOME replaces an installed version that extensions.gnome.org doesn't know with the released one,
# but leaves an extension without a version alone
user-install: METADATA_FILTER = s/,[[:space:]]*"version"[[:space:]]*:[[:space:]]*[0-9]+//; s/"version"[[:space:]]*:[[:space:]]*[0-9]+[[:space:]]*,[[:space:]]*//
user-install: pack
	rm -rf "$${XDG_DATA_HOME:-$$HOME/.local/share}/gnome-shell/extension-updates/$(UUID)"
	gnome-extensions install --force $(ZIP)

install: user-install


test-prefs: user-install
	gnome-extensions prefs $(UUID)


remove:
	rm -rf "$${XDG_DATA_HOME:-$$HOME/.local/share}/gnome-shell/extensions/$(UUID)"


clean:
	rm -rf $(BUILD_DIR) schemas/gschemas.compiled
