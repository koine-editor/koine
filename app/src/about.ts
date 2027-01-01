export interface CreditItem {
  name: string;
  url: string;
  license: string;
  purposeKey: string;
}

export interface CreditGroup {
  titleKey: string;
  items: CreditItem[];
}

export const ABOUT_LICENSE = `BSD 2-Clause License

Copyright (c) 2026, Koine contributors
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

export const CREDIT_GROUPS: CreditGroup[] = [
  {
    titleKey: "credits.group.editor",
    items: [
      {
        name: "CodeMirror 6",
        url: "https://github.com/codemirror/dev",
        license: "MIT",
        purposeKey: "credits.purpose.codemirror",
      },
      {
        name: "Lezer",
        url: "https://github.com/lezer-parser/lezer",
        license: "MIT",
        purposeKey: "credits.purpose.lezer",
      },
      {
        name: "codemirror-lang-typst",
        url: "https://github.com/kxxt/codemirror-lang-typst",
        license: "Apache-2.0",
        purposeKey: "credits.purpose.typstLang",
      },
      {
        name: "PDF.js",
        url: "https://github.com/mozilla/pdf.js",
        license: "Apache-2.0",
        purposeKey: "credits.purpose.pdfjs",
      },
    ],
  },
  {
    titleKey: "credits.group.desktop",
    items: [
      {
        name: "Tauri",
        url: "https://github.com/tauri-apps/tauri",
        license: "Apache-2.0 OR MIT",
        purposeKey: "credits.purpose.tauri",
      },
      {
        name: "GTK 4 for Rust",
        url: "https://github.com/gtk-rs/gtk4-rs",
        license: "MIT",
        purposeKey: "credits.purpose.gtk4",
      },
      {
        name: "ashpd",
        url: "https://github.com/bilelmoussaoui/ashpd",
        license: "MIT",
        purposeKey: "credits.purpose.ashpd",
      },
      {
        name: "rfd",
        url: "https://github.com/PolyMeilex/rfd",
        license: "MIT",
        purposeKey: "credits.purpose.rfd",
      },
      {
        name: "libc",
        url: "https://github.com/rust-lang/libc",
        license: "MIT OR Apache-2.0",
        purposeKey: "credits.purpose.libc",
      },
    ],
  },
  {
    titleKey: "credits.group.plugins",
    items: [
      {
        name: "mlua",
        url: "https://github.com/mlua-rs/mlua",
        license: "MIT",
        purposeKey: "credits.purpose.mlua",
      },
      {
        name: "Lua 5.4",
        url: "https://www.lua.org/license.html",
        license: "MIT",
        purposeKey: "credits.purpose.lua",
      },
      {
        name: "serde / serde_json",
        url: "https://github.com/serde-rs/serde",
        license: "MIT OR Apache-2.0",
        purposeKey: "credits.purpose.serde",
      },
      {
        name: "toml",
        url: "https://github.com/toml-rs/toml",
        license: "MIT OR Apache-2.0",
        purposeKey: "credits.purpose.toml",
      },
      {
        name: "regex",
        url: "https://github.com/rust-lang/regex",
        license: "MIT OR Apache-2.0",
        purposeKey: "credits.purpose.regex",
      },
      {
        name: "zip",
        url: "https://github.com/zip-rs/zip2",
        license: "MIT",
        purposeKey: "credits.purpose.zip",
      },
      {
        name: "ed25519-dalek",
        url: "https://github.com/dalek-cryptography/curve25519-dalek/tree/main/ed25519-dalek",
        license: "BSD-3-Clause",
        purposeKey: "credits.purpose.ed25519",
      },
      {
        name: "sha2",
        url: "https://github.com/RustCrypto/hashes",
        license: "MIT OR Apache-2.0",
        purposeKey: "credits.purpose.sha2",
      },
      {
        name: "base64",
        url: "https://github.com/marshallpierce/rust-base64",
        license: "MIT OR Apache-2.0",
        purposeKey: "credits.purpose.base64",
      },
    ],
  },
  {
    titleKey: "credits.group.network",
    items: [
      {
        name: "ureq",
        url: "https://github.com/algesten/ureq",
        license: "MIT OR Apache-2.0",
        purposeKey: "credits.purpose.ureq",
      },
      {
        name: "rustls",
        url: "https://github.com/rustls/rustls",
        license: "Apache-2.0 OR ISC OR MIT",
        purposeKey: "credits.purpose.rustls",
      },
      {
        name: "ring",
        url: "https://github.com/briansmith/ring",
        license: "Apache-2.0 AND ISC",
        purposeKey: "credits.purpose.ring",
      },
      {
        name: "rustls-webpki",
        url: "https://github.com/rustls/webpki",
        license: "ISC",
        purposeKey: "credits.purpose.webpki",
      },
      {
        name: "webpki-roots",
        url: "https://github.com/rustls/webpki-roots",
        license: "CDLA-Permissive-2.0",
        purposeKey: "credits.purpose.roots",
      },
    ],
  },
  {
    titleKey: "credits.group.theme",
    items: [
      {
        name: "IBM Plex Sans SC / Mono",
        url: "https://github.com/IBM/plex",
        license: "SIL OFL 1.1",
        purposeKey: "credits.purpose.plex",
      },
      {
        name: "Carbon Design System icons",
        url: "https://github.com/carbon-design-system/carbon",
        license: "Apache-2.0",
        purposeKey: "credits.purpose.carbonIcons",
      },
    ],
  },
  {
    titleKey: "credits.group.tools",
    items: [
      {
        name: "Vite",
        url: "https://github.com/vitejs/vite",
        license: "MIT",
        purposeKey: "credits.purpose.vite",
      },
      {
        name: "TypeScript",
        url: "https://github.com/microsoft/TypeScript",
        license: "Apache-2.0",
        purposeKey: "credits.purpose.typescript",
      },
      {
        name: "Tauri CLI",
        url: "https://github.com/tauri-apps/tauri",
        license: "Apache-2.0 OR MIT",
        purposeKey: "credits.purpose.tauriCli",
      },
    ],
  },
];
