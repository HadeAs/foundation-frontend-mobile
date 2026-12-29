# Repository Guidelines

## Project Structure & Module Organization

This is a Vue 3 + TypeScript uni-app client. Under `src/`, route views are in `pages/<feature>/`, reusable UI in `components/`, shared logic in `composables/`, real API calls in `services/`, and domain interfaces in `types/`. Global SCSS is in `styles/theme.scss` and `uni.scss`; bundled assets belong in `static/`. Routes and platform metadata live in `pages.json` and `manifest.json`. Tests and test-only backend fixtures sit in `src/services/__tests__/`; product and PDA notes are in `docs/`. Never import test fixtures into application code. See `docs/api-integration.md` for backend setup. Treat `dist/` and `node_modules/` as generated.

## Build, Test, and Development Commands

- `npm ci` installs the exact dependency versions from `package-lock.json`.
- `npm run dev:h5` starts the H5 development server with hot reload.
- `npm run build:h5` creates the production H5 bundle under `dist/build/h5/`.
- `npm test` runs the complete Vitest suite once.
- `npm run typecheck` validates Vue and TypeScript files without emitting output.

Run tests and type checking before opening a pull request. Use HBuilderX for Android/App-Plus packaging and device-specific PDA validation.

## 生成热更新包

当用户要求“生成热更新包”时，直接按以下流程制作本地 WGT 包。仅讨论、记录或取消该流程时不要触发打包。

1. 读取 `src/manifest.json` 的当前版本，将 `versionName` 最后一段数字加 1（如 `1.0.21` → `1.0.22`），将整数 `versionCode` 加 1（如 `121` → `122`）。保留 `appid`、其他配置和用户已有改动。同一次打包重试时沿用本次新版本。
2. 在 HBuilderX 选中当前项目，执行“发行 → 原生 App-制作应用 wgt 包”。也可在项目根目录使用下方等效的 HBuilderX CLI 命令，将占位符替换为清单中的实际应用 ID 和新版本号。

   ```sh
   /Applications/HBuilderX.app/Contents/MacOS/cli publish app --type wgt --project "$PWD" --name "<appid>_<versionName>.wgt" --path "$PWD/unpackage/release"
   ```

3. 等待导出成功，检查本次生成的 WGT 包完整性，核对包内 `manifest.json` 的 `id`、`version.name` 和 `version.code` 与源清单一致。失败时说明原因，避免把旧包当成本次产物。
4. 向用户展示新旧版本号、版本码，以及生成的 WGT 文件的可点击绝对路径。仅生成本地文件，未经用户要求不上传、不修改服务器更新参数。

## Coding Style & Naming Conventions

Use two-space indentation, semicolons, and single quotes in TypeScript. Keep TypeScript strict and prefer explicit domain types over `any`. Vue components use `<script setup lang="ts">`; component filenames are PascalCase (`ScanInput.vue`), composables start with `use` (`usePdaScanner.ts`), and exported types use PascalCase. Keep page filenames lowercase where routes do (`pages/scan/index.vue`). No formatter or linter is configured, so preserve surrounding style and rely on `vue-tsc`.

## Testing Guidelines

Vitest runs in `jsdom` and discovers `src/**/*.test.ts`. Name suites after their module, for example `services/__tests__/scanAdapter.test.ts`. Cover success, failure, state reset, and input-normalization paths for service changes. No coverage threshold is configured; every behavior change should still include a focused regression test.

Default to affected tests, for example `npm test -- src/services/__tests__/warehouseApplication.test.ts`; use `-t` to select relevant contract cases. Reserve the full suite for broad shared changes or an explicit request, rather than running it after every menu update.

Store all future test-related documentation in `docs/tests/`, including test plans, reports, acceptance records, test evidence, and test configuration/data prerequisite checklists. Do not create these documents directly under `docs/`; keep their cross-document links valid. Test source code and fixtures remain in their existing source directories.

## Specification Maintenance

Keep `docs/industrial-mobile-business-spec.md` and `docs/industrial-mobile-prototype-guidelines.md` synchronized with every feature or shared UI change. Remove superseded rules and update each affected change log in the same commit.

## Commit & Pull Request Guidelines

This checkout contains no Git history, so no repository-specific commit convention can be verified. Use short, imperative Conventional Commits such as `feat(scan): support keyboard wedge input` or `fix(auth): clear stale user state`. Pull requests should explain the user impact, link the issue, list validation commands, and include H5 or device screenshots for UI changes. Note every tested target (H5, Android/App-Plus, WeChat) and any PDA hardware assumptions.

## Security & Configuration

Do not commit production credentials, signing files, device identifiers, or vendor PDA secrets. Never log authentication tokens or remembered account data stored on the device. Keep platform permissions in `manifest.json` minimal and document new native capabilities in `docs/`.
