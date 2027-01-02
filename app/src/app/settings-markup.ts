interface NavItem {
  page: string;
  labelKey: string;
  icon?: string;
  hidden?: boolean;
  fallback: string;
}

const NAV_ITEMS: NavItem[] = [
  {
    page: "general",
    labelKey: "settings.general",
    fallback: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5h11M2.5 8h11M2.5 11h11" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="5" y="3.7" width="2.4" height="2.6" fill="none" stroke="currentColor" stroke-width="1.1"/><rect x="9" y="6.7" width="2.4" height="2.6" fill="none" stroke="currentColor" stroke-width="1.1"/><rect x="4" y="9.7" width="2.4" height="2.6" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>`,
  },
  {
    page: "appearance",
    labelKey: "settings.appearance",
    icon: "appearance",
    fallback: `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="5.6" cy="6" r=".9" fill="currentColor"/><circle cx="8" cy="5.1" r=".9" fill="currentColor"/><circle cx="10.4" cy="6.4" r=".9" fill="currentColor"/><path d="M8 13.3c-1.1 0-1.7-1.1-1.2-2.1.4-.8 1.6-1 2.7-.4" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`,
  },
  {
    page: "editor",
    labelKey: "settings.groupEditor",
    icon: "editor",
    fallback: `<svg viewBox="0 0 16 16"><path d="M3 13l.8-3.2L11 2.6l2.4 2.4L6.2 12.2 3 13z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9.5 4.1l2.4 2.4" stroke="currentColor" stroke-width="1.3"/></svg>`,
  },
  {
    page: "preview",
    labelKey: "settings.preview",
    icon: "preview",
    fallback: `<svg viewBox="0 0 16 16"><path d="M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`,
  },
  {
    page: "build",
    labelKey: "settings.buildPage",
    icon: "build",
    fallback: `<svg viewBox="0 0 16 16"><path d="M10.4 2.4a3.4 3.4 0 0 0-3.2 4.5L3 11.1a1.55 1.55 0 0 0 2.2 2.2l4.2-4.2a3.4 3.4 0 0 0 4.3-3.3l-2 2-2.2-2.2 2-1.9c-.3-.5-.6-.9-1.1-1.3z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>`,
  },
  {
    page: "keyboard",
    labelKey: "settings.keyboard",
    fallback: `<svg viewBox="0 0 16 16"><rect x="1.5" y="4" width="13" height="8" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4 6.5h1M7 6.5h1M10 6.5h1M5 9.5h6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>`,
  },
  {
    page: "_sep",
    labelKey: "",
    fallback: "",
  },
  {
    page: "network",
    labelKey: "settings.network",
    icon: "network",
    fallback: `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.5 8h11M8 2.5c2 2 2 9 0 11M8 2.5c-2 2-2 9 0 11" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`,
  },
  {
    page: "updates",
    labelKey: "settings.updates",
    fallback: `<svg viewBox="0 0 16 16"><path d="M12.8 6.4A5.2 5.2 0 1 0 13 9.6M12.8 2.8v3.8H9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 5.2v5M6 8.4l2 2 2-2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  },
  {
    page: "plugins",
    labelKey: "settings.plugins",
    icon: "plugin",
    fallback: `<svg viewBox="0 0 16 16"><path d="M6 2v3M10 2v3M4 5h8v2.5a4 4 0 0 1-4 4 4 4 0 0 1-4-4V5zM8 11.5V14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
  },
  {
    page: "developer",
    labelKey: "settings.developer",
    icon: "developer",
    hidden: true,
    fallback: `<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 6.5 7 8.5l-2.5 2M8.5 10.5h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
  },
  {
    page: "about",
    labelKey: "settings.about",
    icon: "about",
    fallback: `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 7.2V11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="5" r=".8" fill="currentColor"/></svg>`,
  },
];

const NAV_HTML = NAV_ITEMS.map((item) => {
  if (item.page === "_sep") return `<div class="settings-nav-sep" aria-hidden="true"></div>`;
  const active = item.page === "appearance" ? ' class="active"' : "";
  const icon = item.icon ? ` data-icon="${item.icon}"` : "";
  const hidden = item.hidden ? " hidden" : "";
  const devId = item.page === "developer" ? ' id="settings-nav-developer"' : "";
  return `<button type="button" data-page="${item.page}"${active}${icon}${devId}${hidden}><span class="icon-slot" aria-hidden="true"><span class="ui-icon-mask"></span><span class="ui-icon-fallback">${item.fallback}</span></span><span data-i18n="${item.labelKey}">${item.page}</span></button>`;
}).join("");

const BACKGROUND_OPTIONS = `
  <option value="theme" data-i18n="settings.pdfBgTheme">Follow theme</option>
  <option value="white" data-i18n="settings.pdfBgWhite">White</option>
  <option value="light" data-i18n="settings.pdfBgLight">Light gray</option>
  <option value="dark" data-i18n="settings.pdfBgDark">Dark gray</option>
  <option value="black" data-i18n="settings.pdfBgBlack">Black</option>`;

const PAGE_HTML = `
<div class="settings-page" data-page="general" hidden>
  <div class="settings-section-title" data-i18n="settings.groupGeneral">Language and startup</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.language">Interface language</span>
      <span class="setting-control">
        <select id="setting-locale">
          <option value="system" data-i18n="settings.langSystem">Follow system</option>
          <option value="en" data-i18n="settings.langEn">English</option>
          <option value="zh-CN" data-i18n="settings.langZh">Simplified Chinese</option>
        </select>
      </span>
    </label>
    <label class="setting-row">
      <span data-i18n="settings.startup">On startup</span>
      <span class="setting-control">
        <select id="setting-startup">
          <option value="none" data-i18n="settings.startupNone">Open nothing</option>
          <option value="last" data-i18n="settings.startupLast">Open last file</option>
        </select>
      </span>
    </label>
  </div>
  <div class="settings-section-title" data-i18n="settings.groupUpdates">Updates</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="update.channel">Release channel</span>
      <span class="setting-control">
        <select id="setting-update-channel" class="small">
          <option value="stable" data-i18n="update.channelStable">Stable</option>
          <option value="unstable" data-i18n="update.channelUnstable">Unstable</option>
        </select>
      </span>
    </label>
  </div>
</div>

<div class="settings-page" data-page="appearance">
  <div class="settings-section-title" data-i18n="settings.groupTheme">Theme</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.theme">Theme</span>
      <span class="setting-control">
        <select id="setting-theme" class="small">
          <option value="system" data-i18n="settings.themeSystem">Follow system</option>
          <option value="light" data-i18n="settings.themeLight">Light</option>
          <option value="dark" data-i18n="settings.themeDark">Dark</option>
        </select>
      </span>
    </label>
    <div class="setting-row static">
      <span data-i18n="settings.uiStyle">Interface style</span>
      <span class="setting-control settings-manage-wrap">
        <select id="setting-ui-style">
          <option value="" data-i18n="settings.uiStyleDefault">Default</option>
        </select>
        <button type="button" id="ui-style-manage" class="small-btn" data-i18n="settings.manageThemes">Manage themes...</button>
        <div id="ui-style-menu" class="settings-manage-menu" hidden>
          <button type="button" id="ui-style-import" class="small-btn" data-i18n="settings.uiStyleImport">Import theme package...</button>
          <button type="button" id="ui-style-folder" class="small-btn" data-i18n="settings.uiStyleFolder">Open folder</button>
          <button type="button" id="ui-style-remove" class="small-btn" data-i18n="settings.uiStyleRemove" hidden>Remove</button>
        </div>
      </span>
    </div>
  </div>
  <div class="settings-section-title" data-i18n="settings.accent">Accent color</div>
  <div class="settings-card">
    <div class="setting-row static">
      <span data-i18n="settings.accent">Accent color</span>
      <div id="accent-swatches" class="accent-swatches"></div>
    </div>
  </div>
  <div class="settings-section-title" data-i18n="settings.groupTypography">Interface typography</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.uiFont">Interface font</span>
      <input id="setting-ui-font" class="text-input" type="text" placeholder="system-ui, sans-serif" />
    </label>
    <label class="setting-row">
      <span data-i18n="settings.uiFontSize">Interface font size</span>
      <span class="setting-control">
        <input id="setting-ui-font-size" type="number" min="10" max="20" step="1" />
        <span class="unit">px</span>
      </span>
    </label>
  </div>
</div>

<div class="settings-page" data-page="editor" hidden>
  <div class="settings-section-title" data-i18n="settings.groupEditor">Editor</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.fontFamily">Code font</span>
      <input id="setting-font-family" class="text-input" type="text" list="font-presets" placeholder="ui-monospace, Menlo, monospace" />
    </label>
    <label class="setting-row">
      <span data-i18n="settings.fontSize">Editor font size</span>
      <span class="setting-control">
        <input id="setting-font-size" type="number" min="10" max="24" step="1" />
        <span class="unit">px</span>
      </span>
    </label>
    <label class="setting-row">
      <span data-i18n="settings.cursorWidth">Cursor width</span>
      <span class="setting-control">
        <input id="setting-cursor-width" type="number" min="1" max="4" step="1" />
        <span class="unit">px</span>
      </span>
    </label>
    <label class="setting-row">
      <span data-i18n="settings.lineHeight">Line height</span>
      <input id="setting-line-height" type="number" min="1.2" max="2.2" step="0.05" />
    </label>
    <label class="setting-row">
      <span data-i18n="settings.tabSize">Tab width</span>
      <span class="setting-control">
        <input id="setting-tab-size" type="number" min="2" max="8" step="1" />
        <span class="unit" data-i18n="settings.spaces">spaces</span>
      </span>
    </label>
  </div>
  <div class="settings-section-title" data-i18n="settings.groupDisplay">Display</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.wrap">Line wrap</span>
      <input id="setting-line-wrap" class="switch" type="checkbox" />
    </label>
    <label class="setting-row">
      <span data-i18n="settings.showLineNumbers">Show line numbers</span>
      <input id="setting-show-line-numbers" class="switch" type="checkbox" />
    </label>
    <label class="setting-row">
      <span data-i18n="settings.highlightLine">Highlight current line</span>
      <input id="setting-highlight-line" class="switch" type="checkbox" />
    </label>
  </div>
  <div class="settings-section-title" data-i18n="settings.documentTheme">Document theme</div>
  <div id="document-theme-settings"></div>
  <datalist id="font-presets">
    <option value="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"></option>
    <option value="&quot;JetBrains Mono&quot;, monospace"></option>
    <option value="&quot;Fira Code&quot;, monospace"></option>
    <option value="&quot;Noto Sans Mono&quot;, monospace"></option>
  </datalist>
</div>

<div class="settings-page" data-page="preview" hidden>
  <div class="settings-section-title" data-i18n="settings.groupPreviewPdf">PDF preview</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.pdfZoom">Initial zoom</span>
      <span class="setting-control">
        <input id="setting-pdf-zoom" type="number" min="40" max="400" step="5" />
        <span class="unit">%</span>
      </span>
    </label>
    <label class="setting-row">
      <span data-i18n="settings.pdfBackground">PDF background</span>
      <select id="setting-pdf-bg">${BACKGROUND_OPTIONS}</select>
    </label>
  </div>
  <div class="settings-section-title" data-i18n="settings.groupPreviewHtml">HTML preview</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.htmlZoom">Initial zoom</span>
      <span class="setting-control">
        <input id="setting-html-zoom" type="number" min="40" max="400" step="5" />
        <span class="unit">%</span>
      </span>
    </label>
    <label class="setting-row">
      <span data-i18n="settings.htmlBackground">HTML background</span>
      <select id="setting-html-bg">${BACKGROUND_OPTIONS}</select>
    </label>
  </div>
  <div class="settings-section-title" data-i18n="settings.groupPreviewText">Text preview</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.textZoom">Initial zoom</span>
      <span class="setting-control">
        <input id="setting-text-zoom" type="number" min="40" max="400" step="5" />
        <span class="unit">%</span>
      </span>
    </label>
    <label class="setting-row">
      <span data-i18n="settings.textBackground">Text background</span>
      <select id="setting-text-bg">${BACKGROUND_OPTIONS}</select>
    </label>
  </div>
</div>

<div class="settings-page" data-page="build" hidden>
  <div class="settings-section-title" data-i18n="settings.buildDefaults">Default build behavior</div>
  <div class="settings-card">
    <label class="setting-row">
      <span data-i18n="settings.autoBuild">Build automatically on save</span>
      <input id="setting-auto-build" class="switch" type="checkbox" />
    </label>
    <label class="setting-row">
      <span data-i18n="settings.buildTimeout">Build timeout (seconds)</span>
      <span class="setting-control">
        <input id="setting-build-timeout" type="number" min="10" max="3600" step="10" />
        <span class="unit" data-i18n="settings.secondsShort">s</span>
      </span>
    </label>
    <label class="setting-row">
      <span data-i18n="settings.autoShowLog">Show log while building</span>
      <select id="setting-auto-show-log">
        <option value="always" data-i18n="settings.logAlways">Always</option>
        <option value="problems" data-i18n="settings.logProblems">Errors and warnings</option>
        <option value="never" data-i18n="settings.logNever">Never</option>
      </select>
    </label>
  </div>
  <div class="settings-section-title" data-i18n="settings.buildOverrides">Plugin overrides</div>
  <p class="settings-note" data-i18n="settings.buildOverridesHelp">Language plugins can override these defaults in their own settings.</p>
  <div id="build-plugin-overrides" class="settings-card"></div>
</div>

<div class="settings-page" data-page="keyboard" hidden>
  <div class="settings-section-title" data-i18n="shortcuts.title">Shortcut reference</div>
  <div class="settings-shortcut-search">
    <input id="shortcut-search" class="text-input" type="search" placeholder="Search actions or shortcuts..." data-i18n-placeholder="shortcuts.search" />
  </div>
  <div class="settings-card shortcut-list">
    <div class="shortcut-head">
      <span data-i18n="shortcuts.action">Action</span>
      <span data-i18n="shortcuts.scope">Scope</span>
      <span data-i18n="shortcuts.keys">Shortcut</span>
    </div>
    <div id="shortcut-list"></div>
    <div id="shortcut-empty" class="empty" hidden data-i18n="shortcuts.empty">No matching shortcuts</div>
  </div>
</div>

<div class="settings-page" data-page="network" hidden>
  <div class="settings-section-title" data-i18n="settings.downloadProxy">Download proxy</div>
  <div class="settings-card">
    <label class="setting-row stacked">
      <span class="setting-label">
        <span data-i18n="settings.downloadProxy">Download proxy</span>
        <small data-i18n="settings.downloadProxyShort">Used for app updates and plugin downloads; one rule per line.</small>
      </span>
      <textarea id="setting-download-rules" class="text-input download-rules" rows="5" spellcheck="false" placeholder="https://api.github.com/ =&gt; https://gh-proxy.com/https://api.github.com/&#10;https://github.com/ =&gt; https://gh-proxy.com/https://github.com/"></textarea>
      <details class="proxy-format">
        <summary data-i18n="settings.downloadProxyFormat">Format details</summary>
        <p class="settings-note" data-i18n="settings.downloadProxyHelp">One rule per line: literal prefix =&gt; replacement. Use /pattern/flags =&gt; replacement for a regular expression (flags: g, i, m, s, x). Applies to app updates and plugin downloads; rewritten URLs must stay HTTPS or loopback HTTP.</p>
      </details>
    </label>
  </div>
</div>

<div class="settings-page" data-page="updates" hidden>
  <div class="settings-section-title" data-i18n="settings.updates">Updates</div>
  <div class="settings-card about-update-table">
    <div class="update-row"><span data-i18n="update.currentVersion">Current version</span><span id="update-current">0.3.0-unstable</span></div>
    <div class="update-row"><span data-i18n="update.latestVersion">Latest version</span><span id="update-latest">&mdash;</span></div>
    <div class="update-row"><span data-i18n="update.installType">Installation type</span><span id="update-kind">&mdash;</span></div>
    <div class="update-row"><span data-i18n="update.method">Update method</span><span id="update-method" class="update-method">&mdash;</span></div>
  </div>
  <div id="update-available" class="settings-card update-available" hidden>
    <div id="update-available-title" class="update-available-title"></div>
    <pre id="update-notes" class="update-notes" hidden></pre>
  </div>
  <p id="update-blocker" class="settings-note" hidden></p>
  <pre id="update-dev-command" class="update-command" hidden></pre>
  <p id="update-message" class="update-message" hidden></p>
  <p id="update-error" class="about-error" hidden></p>
  <div id="update-progress" class="update-progress" hidden>
    <div id="update-progress-track" class="update-progress-track" role="progressbar">
      <span id="update-progress-bar"></span>
    </div>
    <div class="update-progress-head">
      <span id="update-progress-label"></span>
      <span id="update-progress-size"></span>
    </div>
  </div>
  <div class="about-update-actions">
    <button type="button" id="update-check" class="small-btn" data-i18n="update.check">Check for updates</button>
    <button type="button" id="update-install" class="suggested" data-i18n="update.install" hidden>Download and install</button>
    <button type="button" id="update-cancel" class="small-btn" data-i18n="update.cancel" hidden>Cancel download</button>
    <button type="button" id="update-release" class="small-btn" data-i18n="update.releasePage" hidden>Open release page</button>
  </div>
  <p class="settings-note" data-i18n="update.note">Updates are downloaded from the official GitHub releases, verified against the manifest SHA-256, and installed after Koine exits.</p>
</div>

<div class="settings-page" data-page="plugins" hidden>
  <div class="plugin-tabs" role="tablist">
    <button type="button" class="plugin-tab active" data-plugin-tab="installed" role="tab" data-i18n="plugins.tabInstalled">Installed</button>
    <button type="button" class="plugin-tab" data-plugin-tab="updates" role="tab">
      <span data-i18n="plugins.tabUpdates">Updates</span>
      <span id="plugin-update-count" class="plugin-tab-count" hidden></span>
    </button>
    <button type="button" class="plugin-tab" data-plugin-tab="trust" role="tab" data-i18n="plugins.tabTrust">Trust</button>
  </div>
  <div id="plugin-message" class="plugin-message" hidden></div>
  <div id="plugin-tab-installed" class="plugin-tab-page">
    <div class="plugin-toolbar">
      <button type="button" id="plugin-import" class="small-btn" data-i18n="plugins.import">Import .knx...</button>
      <button type="button" id="plugin-open-folder" class="small-btn" data-i18n="plugins.openFolder">Plugin folder</button>
    </div>
    <div id="plugin-list" class="plugin-list"></div>
  </div>
  <div id="plugin-tab-updates" class="plugin-tab-page" hidden>
    <div class="settings-card">
      <div class="setting-row static">
        <span data-i18n="plugins.updatesNote">Installed plugins can declare an update source in plugin.toml.</span>
        <span class="setting-control">
          <button type="button" id="plugin-check-updates" class="small-btn" data-i18n="plugins.checkUpdates">Check for updates</button>
          <button type="button" id="plugin-update-all" class="small-btn" disabled data-i18n="plugins.updateAll">Update all</button>
        </span>
      </div>
    </div>
    <div id="plugin-update-list" class="plugin-update-list"></div>
  </div>
  <div id="plugin-tab-trust" class="plugin-tab-page" hidden>
    <div class="settings-card">
      <div class="setting-row static">
        <span data-i18n="plugins.trustNote">Koine ships with no trusted signers. Keys you trust are stored only in this user profile.</span>
        <code class="plugin-trust-path">trusted-keys.toml</code>
      </div>
    </div>
    <div id="trusted-keys" class="plugin-trust-list"></div>
  </div>
  <section id="plugin-settings-view" class="plugin-settings-view" hidden>
    <div class="plugin-settings-head">
      <button type="button" id="plugin-settings-back" class="small-btn" data-i18n="plugins.back">Back</button>
      <span id="plugin-settings-mark" class="plugin-mark" aria-hidden="true"></span>
      <div class="plugin-settings-title">
        <strong id="plugin-settings-name"></strong>
        <span id="plugin-settings-version" class="plugin-id"></span>
      </div>
    </div>
    <div id="plugin-settings-form" class="plugin-settings-form"></div>
  </section>
</div>

<div class="settings-page" data-page="about" hidden>
  <div id="about-home" class="about-view">
    <div class="about-hero">
      <img class="about-logo" src="/koine-icon.svg" alt="" draggable="false" />
      <div class="about-name">Koine</div>
      <div class="about-version"><span id="about-version">0.3.0-unstable</span> &middot; BSD-2-Clause</div>
      <p class="about-tagline" data-i18n="about.tagline">A UNIX-philosophy modular editor for TeX, Typst, Roff and other document formats.</p>
    </div>
    <div class="settings-card about-links">
      <button type="button" class="about-link-row" id="about-open-source">
        <span class="about-link-text">
          <strong data-i18n="about.source">Source code</strong>
          <span data-i18n="about.sourceHint">github.com/koine-editor/koine</span>
        </span>
        <span class="about-link-mark" aria-hidden="true">&#8599;</span>
      </button>
      <button type="button" class="about-link-row" id="about-open-plugins">
        <span class="about-link-text">
          <strong data-i18n="about.pluginsRepo">Plugin repository</strong>
          <span data-i18n="about.pluginsRepoHint">github.com/koine-editor/koine-plugins</span>
        </span>
        <span class="about-link-mark" aria-hidden="true">&#8599;</span>
      </button>
      <button type="button" class="about-link-row" id="about-open-onboarding">
        <span class="about-link-text">
          <strong data-i18n="about.onboarding">Setup guide</strong>
          <span data-i18n="about.onboardingHint">Choose languages and check dependencies again</span>
        </span>
        <span class="about-link-mark" aria-hidden="true">&#8250;</span>
      </button>
      <button type="button" class="about-link-row" id="about-open-credits">
        <span class="about-link-text">
          <strong data-i18n="about.credits">Third-party acknowledgements</strong>
          <span data-i18n="about.creditsHint">Libraries and tools used by Koine</span>
        </span>
        <span class="about-link-mark" aria-hidden="true">&#8250;</span>
      </button>
      <button type="button" class="about-link-row" id="about-open-license">
        <span class="about-link-text">
          <strong data-i18n="about.license">License</strong>
          <span data-i18n="about.licenseHint">BSD 2-Clause</span>
        </span>
        <span class="about-link-mark" aria-hidden="true">&#8250;</span>
      </button>
    </div>
    <p id="about-error" class="about-error" hidden></p>
    <p class="settings-note" data-i18n="about.footerNote">Koine is free software. Language support is installed separately as plugins.</p>
  </div>
  <div id="about-credits" class="about-view" hidden>
    <div class="about-subhead">
      <button type="button" class="about-back" id="about-credits-back" data-i18n="about.back">Back</button>
      <h3 data-i18n="about.credits">Third-party acknowledgements</h3>
    </div>
    <p class="settings-note" data-i18n="about.creditsIntro">Koine is distributed under BSD-2-Clause. It uses and embeds the following third-party software; each project remains under its own license.</p>
    <div id="about-credits-list" class="about-credits-list"></div>
    <p class="settings-note" data-i18n="about.externalToolsNote">External tools such as Typst, TeX Live (latexmk, SyncTeX), groff and Asciidoctor PDF are not bundled; Koine runs the copies installed on your system.</p>
  </div>
  <div id="about-license" class="about-view" hidden>
    <div class="about-subhead">
      <button type="button" class="about-back" id="about-license-back" data-i18n="about.back">Back</button>
      <h3 data-i18n="about.license">License</h3>
    </div>
    <div class="settings-card about-license">
      <pre id="about-license-text"></pre>
    </div>
  </div>
</div>

<div id="settings-empty" class="settings-empty" hidden data-i18n="settings.noResults">No matching settings</div>`;

const MARKUP = `
<div id="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-page-title">
  <aside class="settings-sidebar">
    <input id="settings-search" class="settings-search" type="search" placeholder="Search..." data-i18n-placeholder="settings.search" />
    <nav id="settings-nav" class="settings-nav">${NAV_HTML}</nav>
  </aside>
  <section class="settings-main">
    <header class="settings-main-header">
      <h2 id="settings-page-title">Settings</h2>
      <button id="settings-close" class="flat icon-btn" title="Close" aria-label="Close" data-i18n-title="settings.close" data-i18n-label="settings.close">&times;</button>
    </header>
    <div id="settings-scroll" class="settings-scroll">${PAGE_HTML}</div>
    <footer class="settings-footer">
      <button id="settings-reset" class="flat hb-btn" type="button" aria-haspopup="menu" aria-expanded="false" data-i18n="settings.reset">Reset...</button>
      <span class="spacer"></span>
      <button id="settings-done" class="suggested" type="button" data-i18n="settings.done">Done</button>
    </footer>
  </section>
</div>
<div id="settings-reset-menu" class="settings-reset-menu" role="menu" hidden>
  <button type="button" id="settings-reset-page" role="menuitem">
    <span data-i18n="settings.resetPage">Reset current page...</span>
    <small data-i18n="settings.resetPageHint">Restore only this page to defaults</small>
  </button>
  <button type="button" id="settings-reset-all" role="menuitem">
    <span data-i18n="settings.resetAll">Reset all settings...</span>
    <small data-i18n="settings.resetAllHint">Includes layout sizes and plugin build overrides</small>
  </button>
</div>`;

const host = document.getElementById("settings-backdrop");
if (host) host.innerHTML = MARKUP;
