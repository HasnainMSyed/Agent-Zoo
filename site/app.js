(() => {
  "use strict";

  const repo = "HasnainMSyed/Agent-Zoo";
  const api = `https://api.github.com/repos/${repo}/releases/latest`;
  const releases = `https://github.com/${repo}/releases`;
  const formats = {
    deb: { file: /_amd64\.deb$/i, label: "Ubuntu" },
    appimage: { file: /\.AppImage$/i, label: "Linux" },
    win: { file: /\.exe$/i, label: "Windows" },
    mac: { file: /-arm64\.dmg$/i, label: "Mac" }
  };

  async function platform() {
    const ua = navigator.userAgent;
    const hints = navigator.userAgentData;
    const system = hints?.platform || navigator.platform;
    const device = `${ua} ${system}`;
    if (hints?.mobile || /android|iphone|ipad|ipod|mobile|cros|chrome os/i.test(device)) return null;
    // Many Apple Silicon browsers still report "Intel Mac" in the user agent.
    const mac = /macintosh|macintel|macos|mac os x/i.test(device);
    if (mac && navigator.maxTouchPoints > 1) return null; // iPad in desktop mode
    let cpu;
    if (hints?.getHighEntropyValues) {
      try {
        cpu = await hints.getHighEntropyValues(["architecture", "bitness"]);
      } catch {
        // Browsers can withhold these hints.
      }
    }
    if (cpu?.bitness === "32") return null;
    if (mac) return cpu?.architecture === "x86" ? "intelMac" : "mac";
    if (/arm|aarch|i[3-6]86|riscv|ppc|s390/i.test(device) || cpu?.architecture === "arm") return null;
    if (/windows nt [1-6]\.|windows phone/i.test(ua)) return null;
    if (/windows|win32|win64/i.test(device)) return "win";
    if (/ubuntu|linux mint/i.test(device)) return "deb";
    // Most browsers on Ubuntu only say "Linux". The .deb opens with a double click; the AppImage is one link away.
    if (/linux/i.test(device)) return "deb";
    return null;
  }

  async function latestRelease() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(api, { signal: controller.signal, referrerPolicy: "no-referrer" });
      if (response.ok) return await response.json();
    } catch {
      // The release page is still available if the API is blocked or rate limited.
    } finally {
      clearTimeout(timeout);
    }
    return null;
  }

  async function downloads() {
    const [system, release] = await Promise.all([platform(), latestRelease()]);
    const assets = Array.isArray(release?.assets) ? release.assets : [];
    const primary = document.getElementById("main-download");
    const label = primary.querySelector("span");

    for (const ticket of document.querySelectorAll(".ticket")) {
      const key = ticket.dataset.asset;
      const format = formats[key];
      const asset = assets.find(item =>
        typeof item?.name === "string" && format.file.test(item.name) &&
        typeof item.browser_download_url === "string" &&
        item.browser_download_url.startsWith(`${releases}/download/`) &&
        item.browser_download_url.endsWith("/" + encodeURIComponent(item.name))
      );
      if (asset) {
        ticket.href = asset.browser_download_url;
        const size = asset.size > 0 ? ` · ${Math.round(asset.size / 1e6)} MB` : "";
        const version = release.tag_name ? ` ${release.tag_name}` : "";
        ticket.querySelector("small").textContent = `Download${version}${size}`;
      } else {
        ticket.querySelector("use").setAttribute("href", "#external");
      }

      if (key !== system) continue;
      primary.href = ticket.href;
      document.getElementById("other").hidden = false;
      if (!asset) {
        label.textContent = "View GitHub releases";
        primary.querySelector("use").setAttribute("href", "#external");
        continue;
      }
      ticket.classList.add("recommended");
      label.textContent = `Download for ${format.label}`;
    }
    if (system === "mac" || system === "intelMac") {
      const note = document.createElement("small");
      note.textContent = system === "mac" ? "Apple Silicon only" : "Mac requires Apple Silicon";
      label.append(note);
    }
  }
  downloads();

  // Shown once there's something to show. Installers only; the app fetches the same files when it updates.
  const ENOUGH = { downloads: 100, stars: 25 };
  async function popularity() {
    const get = async path => {
      const response = await fetch(`https://api.github.com/repos/${repo}${path}`, { referrerPolicy: "no-referrer" });
      return response.ok ? response.json() : null;
    };
    try {
      const [about, list] = await Promise.all([get(""), get("/releases?per_page=100")]);
      const installers = /(_amd64\.deb|\.AppImage|\.exe|\.dmg|-arm64\.zip)$/i;
      const count = (Array.isArray(list) ? list : []).flatMap(release => release.assets ?? [])
        .reduce((sum, file) => sum + (installers.test(file.name) ? file.download_count : 0), 0);
      const stars = about?.stargazers_count ?? 0;
      const words = [];
      if (count >= ENOUGH.downloads) words.push(`${count.toLocaleString("en")} downloads, updates included`);
      if (stars >= ENOUGH.stars) words.push(`${stars.toLocaleString("en")} stars on GitHub`);
      if (!words.length) return;
      const line = document.getElementById("popularity");
      line.textContent = words.join(" · ");
      line.hidden = false;
    } catch {
      // Nice to have: without GitHub's answer the line stays hidden.
    }
  }
  popularity();

  const theme = document.getElementById("theme");
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  function isDark() {
    return root.dataset.theme ? root.dataset.theme === "dark" : dark.matches;
  }
  function syncTheme() {
    theme.setAttribute("aria-label", isDark() ? "Use light theme" : "Use dark theme");
    theme.querySelector("use").setAttribute("href", isDark() ? "#sun" : "#moon");
  }
  syncTheme();
  theme.hidden = false;
  dark.addEventListener("change", syncTheme);
  theme.addEventListener("click", () => {
    root.dataset.theme = isDark() ? "light" : "dark";
    syncTheme();
  });

  const views = document.querySelectorAll(".switch button");
  for (const tab of views) {
    tab.addEventListener("click", () => {
      for (const view of views) {
        view.setAttribute("aria-pressed", String(tab === view));
        document.getElementById(view.getAttribute("aria-controls")).hidden = tab !== view;
      }
    });
  }

  for (const box of document.querySelectorAll(".cmd")) {
    const code = box.querySelector("code");
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy";
    copy.setAttribute("aria-live", "polite");
    box.append(copy);
    let timer;
    copy.addEventListener("click", async () => {
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(code.textContent);
        copy.textContent = "Copied";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        copy.textContent = "Selected";
      }
      timer = setTimeout(() => { copy.textContent = "Copy"; }, 2000);
    });
  }

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const pals = document.querySelectorAll(".pal");
  for (const pal of document.querySelectorAll("button.pal")) {
    let timer;
    pal.addEventListener("click", () => {
      clearTimeout(timer);
      pal.classList.remove("happy");
      void pal.offsetWidth; // Restart the hop even on a second tap.
      pal.classList.add("happy");
      timer = setTimeout(() => pal.classList.remove("happy"), 1100);
    });
  }

  let frame;
  window.addEventListener("pointermove", event => {
    if (reduced.matches || event.pointerType === "touch" || frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      for (const pal of pals) {
        const rect = pal.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > innerHeight) continue;
        const x = event.clientX - rect.left - rect.width / 2;
        const y = event.clientY - rect.top - rect.height / 2;
        const distance = Math.max(140, Math.hypot(x, y));
        pal.style.setProperty("--x", `${(3 * x / distance).toFixed(1)}px`);
        pal.style.setProperty("--y", `${(2 * y / distance).toFixed(1)}px`);
      }
    });
  }, { passive: true });
})();
