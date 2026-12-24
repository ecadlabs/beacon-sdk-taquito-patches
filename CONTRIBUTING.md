# Contributing

- Open pull requests against `taquito-patches`, one concern each, and explain
  the user-visible impact.
- Keep formatting-only changes separate from behavior changes.
- When porting from `octez.connect` or another external source, record the
  source release or commit in the commit message and pull request.
- When an `eslint-disable` stays for compatibility, give the reason after `--`.
- Type test spies with the real asynchronous method signature.
- `examples/wallet-wc.html` and the WalletConnect end-to-end tests need a Reown
  project ID. Set `BEACON_WC_PROJECT_ID` in your environment, or pass
  `?projectId=<id>` in the page URL; `scripts/static-server.js` serves the
  variable to the page at `/env.js`.
