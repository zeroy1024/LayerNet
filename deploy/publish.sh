#!/usr/bin/env bash
# Only the tag workflow's publish job receives write permissions.
set -euo pipefail
: "${GH_TOKEN:?}" "${IMAGE:?}" "${VERSION:?}" "${RELEASE_TAG:?}" "${LATEST:?}" "${PRERELEASE:?}"
[[ "$GITHUB_REF" == "refs/tags/v$VERSION" && "$RELEASE_TAG" == "v$VERSION" ]]

docker buildx build --platform linux/amd64,linux/arm64 --target packaged \
  --label "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
  --label "org.opencontainers.image.revision=$GITHUB_SHA" \
  --label "org.opencontainers.image.version=$VERSION" \
  --label org.opencontainers.image.licenses=Apache-2.0 \
  --tag "$IMAGE:$VERSION" --push --metadata-file "$RUNNER_TEMP/image.json" -f deploy/Dockerfile .
digest=$(jq -er '."containerimage.digest" | select(startswith("sha256:"))' "$RUNNER_TEMP/image.json")
docker buildx imagetools inspect "$IMAGE@$digest" --raw |
  jq -e '[.manifests[].platform | select(.os=="linux") | .architecture] | sort == ["amd64","arm64"]'

flags=(--latest="$LATEST")
if [[ "$PRERELEASE" == true ]]; then
  flags+=(--prerelease)
fi
gh release create "$RELEASE_TAG" --verify-tag --title "LayerNet $RELEASE_TAG" \
  --generate-notes --notes "Docker \`$IMAGE:$VERSION\` · \`$IMAGE@$digest\`" \
  "${flags[@]}" release/"layernet-$RELEASE_TAG-linux-"{amd64,arm64}.tar.gz release/SHA256SUMS

# Floating tags move only after the release exists, and point to the verified index.
for alias in $ALIASES; do
  docker buildx imagetools create --tag "$IMAGE:$alias" "$IMAGE@$digest"
done
