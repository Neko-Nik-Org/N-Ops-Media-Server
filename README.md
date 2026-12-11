<div align="center">
  <a href="https://nops.app">
    <img alt="N-Ops" src="https://docs.nops.app/img/logo.svg" width="300px">
  </a>
  <br>
  <strong>The media server for N-Ops, the open-source infrastructure control plane.</strong>
  <br>
  <strong>Real-time audio calls, built on WebRTC and mediasoup.</strong>
</div>
<br>
<p align="center">
  <a href="https://github.com/Neko-Nik-Org/N-Ops-Media-Server/blob/main/LICENSE">
    <img src="https://img.shields.io/github/license/Neko-Nik-Org/N-Ops-Media-Server" alt="License">
  </a>
  <img src="https://img.shields.io/github/languages/code-size/Neko-Nik-Org/N-Ops-Media-Server" alt="GitHub code size">
  <img src="https://img.shields.io/github/commit-activity/w/Neko-Nik-Org/N-Ops-Media-Server" alt="GitHub commit activity">
  <img src="https://img.shields.io/github/last-commit/Neko-Nik-Org/N-Ops-Media-Server" alt="GitHub last commit">
  <a href="https://github.com/Neko-Nik-Org/N-Ops-Media-Server/issues">
    <img src="https://img.shields.io/github/issues/Neko-Nik-Org/N-Ops-Media-Server" alt="GitHub issues">
  </a>
  <a href="https://github.com/Neko-Nik-Org/N-Ops-Media-Server/pulls">
    <img src="https://img.shields.io/github/issues-pr/Neko-Nik-Org/N-Ops-Media-Server" alt="GitHub pull requests">
  </a>
  <a href="https://github.com/Neko-Nik-Org/N-Ops-Media-Server/releases">
    <img src="https://img.shields.io/github/v/release/Neko-Nik-Org/N-Ops-Media-Server.svg?style=flat" alt="GitHub Release">
  </a>
</p>

_N-Ops Media Server_ runs the calls in [N-Ops](https://nops.app), built by Neko Nik in partnership with YSPL. It is a WebRTC SFU on [mediasoup](https://mediasoup.org) that hosts call rooms and forwards audio between participants, with active speaker detection and live transcription (no audio recording). The [Main API](https://github.com/Neko-Nik-Org/N-Ops-Main-API) decides who may join a call; this server only carries the media.

N-Ops is in early development; [Project status](https://docs.nops.app/get-started/status) lists what works today.

## Full Documentation

- **Website:** [nops.app](https://nops.app)
- **Docs:** [docs.nops.app](https://docs.nops.app)
- **Docs repo:** [github.com/Neko-Nik-Org/N-Ops-Docs](https://github.com/Neko-Nik-Org/N-Ops-Docs)

---

## **Security**

Calls carry your team's internal conversations during incidents. Report vulnerabilities privately, as described in [Reporting a vulnerability](https://docs.nops.app/security/reporting-vulnerabilities), not in public issues. **Never post real production secrets, session tokens, private keys, or credentials** in issues, pull requests, or public discussions.

---

## **Contributing**

Bug reports, feature proposals and documentation improvements are welcome. See [Contributing](https://docs.nops.app/contributing) for how to help.

---

## **License**

- **Code (Software)**: Licensed under [GPL-3.0](LICENSE)
