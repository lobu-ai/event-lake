# Lobu view validator

These three files come unchanged from [Lobu 29.4.0](https://github.com/lobu-ai/lobu/tree/fcb3bdf8ea9847978d94d9a44cb2c8a5fa51d88b), distributed under the [Apache License 2.0](../LICENSE).

- [docker/view-validator/service.ts](https://github.com/lobu-ai/lobu/blob/fcb3bdf8ea9847978d94d9a44cb2c8a5fa51d88b/docker/view-validator/service.ts)
- [docker/view-validator/validate.ts](https://github.com/lobu-ai/lobu/blob/fcb3bdf8ea9847978d94d9a44cb2c8a5fa51d88b/docker/view-validator/validate.ts)
- [packages/server/src/views/validation-contract.ts](https://github.com/lobu-ai/lobu/blob/fcb3bdf8ea9847978d94d9a44cb2c8a5fa51d88b/packages/server/src/views/validation-contract.ts)

Event Lake adds two local scripts. `install.mjs` installs the headless Chromium shell for the pinned Playwright version. `start.mjs` compiles the upstream service in memory and runs it on an ephemeral loopback port. The validator creates a fresh sandboxed browser for each candidate and checks empty, loading and error cases before Lobu saves a view.

Use this launcher on a trusted development machine with trusted project code. The local Node process runs as your user. For shared or hosted environments, follow [Lobu’s isolated container instructions](https://github.com/lobu-ai/lobu/blob/fcb3bdf8ea9847978d94d9a44cb2c8a5fa51d88b/docs/DOCKER.md#isolated-view-validation). Keep Chromium sandboxing enabled.
