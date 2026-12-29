NAILIT ?= nailit

run:
	npm run compile
	vscode --extensionDevelopmentPath=$(CURDIR) sample.md

package:
	npx vsce package

tangle: docs/slopunslop.md
	$(NAILIT) tangle $< .