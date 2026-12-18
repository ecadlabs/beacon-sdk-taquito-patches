# Contributing

- Open pull requests against `taquito-patches`, one concern each, and explain
  the user-visible impact.
- Keep formatting-only changes separate from behavior changes.
- When porting from `octez.connect` or another external source, record the
  source release or commit in the commit message and pull request.
- When an `eslint-disable` stays for compatibility, give the reason after `--`.
- Type test spies with the real asynchronous method signature.
