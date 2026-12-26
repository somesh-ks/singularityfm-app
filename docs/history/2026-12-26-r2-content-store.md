# The content store on Cloudflare R2, switched off

2026-12-26. D406; the move itself is runbook section 17.

## Asked

A plan to move his Vercel projects to Cloudflare, then "Prepare it" for its first step: the podcast app's files. Nothing goes live until he approves the merge.

## What changed

- `packages/core/src/r2.ts`: signing, five calls and the settings. `packages/engine/src/publish/contentStore.ts` picks the store for every command; before, five commands each read the Blob token themselves.
- `apps/web/src/server/r2BlobStore.ts`: the narrate store on R2. The four routes open either store through `openBlobStore`.
- `singularity store-copy` and `store-copy.yml`: the copy, both ways, by hand only.
- The content policy names the new host. `deploy-due.yml` asks whichever store is in use whether a build can read it, so its checkout now comes first.

## Found on the way

- A digest's file, a narration's pointer and a share link each hold the full address of their audio. A plain copy would have left every old briefing playing from Blob. The copy rewrites the files and gives the manifest the new hashes.
- An ordinary cache in front of R2 breaks two things Blob does by itself: it keeps a 404 for 3 minutes, and it can store an answer without its CORS header. Both are rules in the runbook.

- R2 makes an ETag from the bytes, so an overwrite with a fixed body can match twice: the narration marker is claimed with a random one. The review before the push found it.

## How it was checked

Unit tests, with the signatures checked against Amazon's published examples and the bucket faked in memory. No request has reached a real bucket: the key is his to make.
