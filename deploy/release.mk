# CI uses the same isolated volumes as the local test targets. No ET, TUN or Docker socket.
.PHONY: ci test-release-tools export-web package package-ci package-archive
ci: test-lint test-web test-dist test-server test-api test-release-tools

# GitHub caches downloads only. Docker volumes still own all build outputs.
.PHONY: ci-restore ci-save
ci-restore: image-tools
	@$(TOOLS) tar -C /cache -xf - < .local/downloads.tar

ci-save: image-tools
	@mkdir -p .local
	@$(TOOLS) sh -ec 'mkdir -p /cache/pnpm; tar -C /cache -cf - cargo/registry/cache cargo/registry/index cargo/git/db pnpm' > .local/downloads.tar

test-release-tools: image-tools test-docker-cleanup
	@$(TOOLS) python3 -B -m unittest scripts.tests.test_release

# Transfer just the web assets between jobs. The runner binds the extracted
# directory as /work/web/dist instead of rebuilding it for each architecture.
export-web: image-tools
	@mkdir -p release
	@$(TOOLS) sh -ec 'test -s web/dist/index.html; tar -C web/dist -czf - .' > release/web.tar.gz

package: test-release package-archive
package-ci: release-binary package-archive

package-archive: image-tools
	@mkdir -p release
	@set -eu; \
	  tag=$$($(TOOLS) python3 -B -c 'from scripts.release import version; print(version())'); \
	  arch=$$($(TOOLS) dpkg --print-architecture); \
	  file="release/layernet-$$tag-linux-$$arch.tar.gz"; \
	  $(TEST) -e RELEASE_TAG -e RELEASE_ARCH -e RELEASE_SOURCE tools python3 -B -m scripts.release package > "$$file.partial"; \
	  tar -tzf "$$file.partial" >/dev/null; \
	  mv "$$file.partial" "$$file"; \
	  echo "$$file"

# Extract only the executable from the expected archive, never arbitrary paths.
.PHONY: unpack-package verify-package
unpack-package:
	@set -eu; \
	  arch="$${RELEASE_ARCH:?}"; \
	  case "$$arch" in amd64|arm64) ;; *) exit 2;; esac; \
	  name="layernet-$${RELEASE_TAG:?}-linux-$$arch"; \
	  dir="release/bin/$$arch"; mkdir -p "$$dir"; \
	  tar -xOzf "release/$$name.tar.gz" "$$name/layernet-server" > "$$dir/layernet-server"; \
	  test -s "$$dir/layernet-server"

verify-package: unpack-package
	@set -eu; . ./deploy/dev/temporary.sh; temporary_image "$(PROJECT)-release"; \
	  image="$$resource"; \
	  $(BUILD) $(TEMP_LABELS) --target packaged --platform "linux/$$RELEASE_ARCH" -t "$$image" -f deploy/Dockerfile .; \
	  docker run --rm --network none --read-only "$$image" --version; \
	  expected=$$(shasum -a 256 "release/bin/$$RELEASE_ARCH/layernet-server"); \
	  actual=$$(docker run --rm --network none --read-only --entrypoint sha256sum "$$image" /usr/local/bin/layernet-server); \
	  test "$${expected%% *}" = "$${actual%% *}"
