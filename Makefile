NAILIT ?= nailit

run:
	npm run compile
	vscode --extensionDevelopmentPath=$(CURDIR) sample.md

package:
	npx vsce package

tangle: docs/slopunslop.md docs/slopunslop-jetbrains.md
	$(NAILIT) tangle docs/slopunslop.md .
	$(NAILIT) tangle docs/slopunslop-jetbrains.md .

jetbrains:
	cd jetbrains && ./gradlew buildPlugin

.PHONY: run package tangle jetbrains