# AGENTS.md — WDX Git 维护约定

发布流程的完整步骤在 [RELEASING.md](RELEASING.md)，固定实现在
`scripts/publish-npm.sh`（预检/登录/发布/打 tag/等 registry）。本文件只写代码和
脚本管不住的判断规则。Host ↔ Client 契约见 [PROTOCOL.md](PROTOCOL.md)，
文档与代码的一致性由 `test/docs.test.mjs` 强制。

## 事实

- npm 包 `dsh-wdx-git`（unscoped，public），官方源 `https://registry.npmjs.org/`。
  镜像（npmmirror）不能发布；`package.json` 的 `publishConfig` 和脚本都已锁官方源。
- `engines.dsh: ">=0.2.0 <0.3.0"`；发布前 `npm test` 必须通过（脚本会跑）。

## 发布判断规则（脚本无法替你决定）

- 发布只走 `npm run release`；不要直接非交互 `npm publish`（stdin 非 TTY 会 EOTP）。
- 2FA 走浏览器验证：不要向用户索要验证码；只有用户主动给 OTP 才用 `--otp=`。
  看到 `AUTH_BROWSER_OPENED` / `LOGIN_BROWSER_OPENED` 后等用户在浏览器完成，
  不要另起发布进程。
- 脚本不 commit、不 push；`git push origin main --tags` 必须由用户明确同意。
- 版本号不可复用；有问题的版本用 `npm deprecate`，再发新版本。
- 用户没要求时：不发布、不安装到 DSH、不动 profile、不删本地 `link:` 开发版。

## 禁止提交

`.npmrc`、token、OTP、`.DS_Store`、`*.tgz`、`node_modules`（`.gitignore` 已挡大部分，
提交前仍要过目 `git status`）。