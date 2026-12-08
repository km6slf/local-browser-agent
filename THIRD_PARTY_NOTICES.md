# Third-party notices

Local Browser Agent bundles open-source packages. Shipped dependencies are restricted to MIT, Apache-2.0, BSD, ISC and
0BSD licenses, enforced by `npm run licenses` in `extension/` (constitution V).

## Bundled packages (direct)
| Package | License |
| --- | --- |
| react, react-dom | MIT |
| @assistant-ui/react | MIT |
| ai, @ai-sdk/openai-compatible (Vercel AI SDK) | Apache-2.0 |
| zod | MIT |
| dexie | Apache-2.0 |
| tailwindcss (build-time CSS) | MIT |

Transitive packages: run `npx license-checker-rseidelsohn --production` in `extension/` for the full list.

## Code adapted from other projects
None yet. When code or ideas are adapted (e.g. from nanobrowser, browser-use, Playwright MCP), list the project,
license, upstream commit and the files here, and keep the original license header in each adapted file.
