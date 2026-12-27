// Serialized into the isolated browser bundle, never executed by Node.
export function runColourSelectionTests(require) {
  const React = require("react");
  const { createRoot, hydrateRoot } = require("react-dom/client");
  const { renderToString } = require("react-dom/server");
  const { flushSync } = require("react-dom");
  const container = document.getElementById("root");
  let root;
  const other = createRoot(document.getElementById("other"));
  const palette = ["#111111", "#ffffff"];
  const dark = { hex: palette[0], lightness: 0.1, axisA: 0, axisB: 0, featureSpace: "oklab" };
  const light = { ...dark, hex: palette[1], lightness: 0.9 };
  const photo = (filename, colours = [dark, light]) => ({
    filename, width: 300, height: 200, year: "2026", imageUrl: "/synthetic.jpg", palette: colours,
  });
  const catalogue = (sourceColours = [dark, light]) => [
    photo("first.jpg", sourceColours), photo("independent.jpg"), photo("next.jpg"),
    ...Array.from({ length: 80 }, (_, index) => photo("dark-" + index + ".jpg", [dark])),
    ...Array.from({ length: 80 }, (_, index) => photo("light-" + index + ".jpg", [light])),
  ];
  let Selection, requests;
  const unexpectedFetches = [];
  window.fetch = (url, options) => {
    if (url !== "/api/gallery/palettes") {
      unexpectedFetches.push(String(url));
      return Promise.reject(Error("Unexpected fixture fetch"));
    }
    return new Promise((resolve, reject) => requests.push({ resolve, reject, options }));
  };
  const observers = [];
  const NativeIntersectionObserver = window.IntersectionObserver;
  window.IntersectionObserver = class {
    constructor(callback, options) {
      if (options?.rootMargin !== "1000px 0px") return new NativeIntersectionObserver(callback, options);
      this.callback = callback; this.options = options; observers.push(this);
    }
    observe() {}
    disconnect() { this.disconnected = true; }
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(predicate, message) {
    for (let index = 0; index < 150; index++) {
      if (predicate()) return;
      await wait(10);
    }
    throw Error(message);
  }
  const node = (selector, id = "root") => document.querySelector("#" + id + " " + selector);
  const hero = (id = "root") => node("figure button", id);
  const swatch = (index, id = "root") => node("nav", id).querySelectorAll("button")[index];
  const retry = (id = "root") => node("button[aria-disabled]", id);
  const feedback = (id = "root") => node("[role=status]", id)?.textContent;
  const matches = (id = "root") => Array.from(document.querySelectorAll(`#${id} article a`),
    link => decodeURIComponent(link.pathname.slice("/gallery/".length)));
  const hasColourMatches = colour => matches().some(name => name.startsWith(colour + "-")) &&
    !matches().some(name => name.startsWith((colour === "dark" ? "light" : "dark") + "-"));
  const click = element => flushSync(() => element.click());
  function reset() {
    flushSync(() => { root.render(null); other.render(null); });
    Selection = require.freshSelection();
    requests = [];
  }
  function selection(filename, colours) {
    return React.createElement(Selection, {
      key: filename, currentFilename: filename, palette: colours,
    }, React.createElement("img", {
      alt: "server photograph child", width: 600, height: 400,
      style: { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" },
      src: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#ddd"/><path d="M0 400 250 100 600 400" fill="#666"/></svg>'),
    }));
  }
  function mount(filename = "first.jpg", target = root, colours = palette) {
    flushSync(() => target.render(selection(filename, colours)));
  }
  const currentRequest = () => requests.at(-1);
  const resolve = (index, data = catalogue(), etag = '"catalogue"') =>
    requests[index].resolve(Response.json(data, { headers: { ETag: etag } }));
  const resolveLatest = (data, etag) => resolve(requests.length - 1, data, etag);
  const unchanged = () => {
    const request = currentRequest();
    const etag = request.options.headers?.["If-None-Match"];
    if (!etag) throw Error("Warm validation must send If-None-Match");
    request.resolve(new Response(null, { status: 304, headers: { ETag: etag } }));
  };
  const ready = async (id = "root") => {
    await wait(0); // Let updates scheduled by passive effects leave the old DOM.
    await until(() => node("[aria-busy=false]", id) && !retry(id), "Gallery did not settle");
  };
  const paginationObserver = async () => {
    const active = () => observers.find(value => !value.disconnected);
    await until(active, "The settled gallery did not start observing pagination");
    return active();
  };
  const failed = (id = "root") => until(() => retry(id) && retry(id).getAttribute("aria-disabled") === "false", "Failure did not expose Retry");
  const checks = [];
  function check(value, message) { if (!value) throw Error(message); checks.push(message); }

  // Used by the owning runner for real keyboard input, responsive checks and
  // screenshots after the asynchronous scheduling suite completes.
  window.colourFixture = {
    requests: () => requests.length,
    resolve: () => resolve(requests.length - 1),
    async switchThumbnails(prefix, mode) {
      reset(); mount(); click(swatch(0));
      const photos = catalogue().filter(({ filename }) => !["independent.jpg", "next.jpg"].includes(filename));
      resolveLatest(photos.map(photo => photo.filename.startsWith("light-")
        ? { ...photo, imageUrl: prefix + photo.filename } : photo));
      await ready();
      scrollTo(0, mode === "offscreen" ? document.body.scrollHeight : 100);
      click(swatch(1));
      await wait(50);
      if (mode === "interrupt") {
        unchanged();
        await until(() => node("section[inert]"), "Exit did not start");
        click(swatch(0));
        resolveLatest(photos.filter(photo => !photo.filename.startsWith("light-")), '"withdrawn"');
        await ready();
        check(hasColourMatches("dark"), "Interrupted switch keeps the validated dark results");
        return;
      }
      const validation = performance.now();
      let swap;
      const observer = new MutationObserver(() => {
        if (hasColourMatches("light")) swap ??= performance.now();
      });
      observer.observe(container, { childList: true, subtree: true });
      unchanged();
      await ready();
      observer.disconnect();
      if (mode === "offscreen") {
        await wait(100);
        return;
      }
      const images = [...container.querySelectorAll("[data-colour-results] > div > article:first-child img")];
      await until(() => images.every(image => image.complete && image.naturalWidth), "First row did not load");
      const requests = performance.getEntriesByType("resource")
        .filter(entry => new URL(entry.name).pathname.startsWith(prefix));
      return { validation, swap, row: images.map(image => image.currentSrc),
        requests: requests.map(({ name, startTime }) => ({ name, startTime })) };
    },
    async preview(state) {
      reset(); mount();
      if (state === "loading") return;
      if (state === "empty") { resolve(0, [photo("first.jpg")]); await ready(); return; }
      if (state === "stale") {
        click(swatch(0)); resolveLatest(catalogue([dark])); await ready();
        click(swatch(1)); unchanged(); await failed(); return;
      }
      requests[0].reject(Error("synthetic offline"));
      await failed();
    },
    unexpectedFetches,
  };

  (async () => {
    Selection = require.freshSelection();
    requests = [];
    const initial = selection("first.jpg", palette);
    container.innerHTML = renderToString(initial);
    const slot = node("nav").getBoundingClientRect();
    for (const button of node("nav").querySelectorAll("button")) {
      check(button.disabled, "Unhydrated swatches must not accept input");
      check(!button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), "Unhydrated swatches stay hidden");
      check(!button.getAnimations().length, "Reveal waits for hydration");
    }
    root = hydrateRoot(container, initial);
    await until(() => requests.length && !swatch(0).disabled, "Hydration did not enable swatches");
    const hydrated = node("nav").getBoundingClientRect();
    check(slot.height > 0 && slot.height === hydrated.height && slot.top === hydrated.top, "Hydration preserves the swatch slot");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    check(getComputedStyle(swatch(0)).animationDuration === (reduced ? "0s" : "0.3s"), "Hydration preserves swatch reveal timing");
    check(hero().disabled, "Hero starts disabled");
    check(node("img").alt === "server photograph child", "Server photograph survives initial loading");
    check(feedback() === "Finding colour matches…", "Slow initial fetch exposes polite pending feedback");
    check(node("[role=status]").getAttribute("aria-atomic") === "true" && !node("[role=alert]"), "Feedback uses one atomic polite status, not duplicate alerts");
    click(swatch(0));
    check(!hero().disabled, "Swatches and hero remain usable during loading");
    check(swatch(0).getAttribute("aria-pressed") === "true", "Swatch reflects sole selected hex");
    check(requests.length === 2 && requests[0].options.signal.aborted,
      "Selection validates with its own request and supersedes the initial selection");
    mount("independent.jpg", other);
    check(hero("other").disabled, "Independent selection owner stays unfiltered");
    check(requests.length === 3 && !requests[1].options.signal.aborted,
      "A later owner validates independently without cancelling another owner's request");
    resolve(2); await ready("other"); resolve(1); await ready();
    resolve(0, [], '"outdated"');
    check(hasColourMatches("dark"), "Real matcher uses selected swatch");
    check(matches().length === 36, "Initial results retain 36-item pagination");
    const observer = await paginationObserver();
    check(observer.options.rootMargin === "1000px 0px", "Pagination retains 1000px observer threshold");
    flushSync(() => observer.callback([{ isIntersecting: true }]));
    check(matches().length === 72, "Observer reveals next 36 results");
    click(hero()); unchanged(); await ready();
    check(hero().disabled && swatch(0).getAttribute("aria-pressed") === "false", "Hero resets selection and pressed state together");
    check(matches().includes("independent.jpg"), "Reset restores full-palette matching");
    await until(() => getComputedStyle(node("[aria-busy]")).opacity === "1", "Reset did not finish revealing results");
    const gridTop = node("[aria-busy]").getBoundingClientRect().top;
    const hidden = [];
    const fades = new MutationObserver(records => hidden.push(...records));
    fades.observe(node("[aria-busy]"), { attributes: true, attributeFilter: ["class"] });
    click(swatch(0));
    await wait(150);
    const pendingGrid = node("[aria-busy=true]");
    check(!pendingGrid.inert && getComputedStyle(pendingGrid).opacity === "1",
      "Slow validation keeps the previous grid visible and usable");
    unchanged();
    if (reduced) {
      await until(() => hasColourMatches("dark"), "Reduced motion did not update results");
      check(!hidden.length, "Reduced motion never hides the matches during a switch");
    } else {
      await until(() => node("[aria-busy=true].opacity-0"), "Colour switch did not start fading the grid");
    }
    fades.disconnect();
    check(node("[aria-busy]").getBoundingClientRect().top === gridTop, "Switching colours leaves no loading text row above the grid");
    click(swatch(1)); unchanged();
    await until(() => hasColourMatches("light"), "Light swatch did not update results");
    await ready();
    check(hasColourMatches("light"), "Cancelled fade cannot overwrite latest selection");
    click(swatch(0)); unchanged(); await wait(10);
    mount("next.jpg"); unchanged(); await ready();
    check(hero().disabled, "Keyed navigation resets hero before stale fade completes");
    check(!matches().includes("next.jpg") && matches().includes("first.jpg"), "Unmount cancels previous photograph fade");
    check(requests.length === 8 && currentRequest().options.headers["If-None-Match"] === '"catalogue"',
      "Warm navigation validates the latest catalogue; late data cannot change its ETag");
    check(getComputedStyle(swatch(0)).transitionDuration.split(", ").every(value => value === (reduced ? "0s" : "0.3s")), "Swatches preserve reduced-motion duration");
    check(getComputedStyle(node("[aria-busy]")).transitionProperty === (reduced ? "none" : "opacity"), "Gallery preserves reduced-motion CSS");

    for (const [label, failRequest] of [
      ["HTTP 500", request => request.resolve(new Response("", { status: 500 }))],
      ["rejected fetch", request => request.reject(Error("offline"))],
      ["invalid JSON", request => request.resolve(new Response("{", { headers: { "Content-Type": "application/json" } }))],
      ["malformed 2xx", request => request.resolve(Response.json([{ ...photo("first.jpg"), palette: [{ hex: "#111111" }] }]))],
      ["invalid matching result", request => request.resolve(Response.json(catalogue([dark])))],
    ]) {
      reset(); mount(); click(swatch(1));
      failRequest(currentRequest()); await failed();
      check(feedback() === "Colour matches didn't load.", label + " exposes useful failure");
      check(swatch(1).getAttribute("aria-pressed") === "true", label + " preserves selected swatch");
      const button = retry();
      button.focus(); click(button); click(button);
      check(button.getAttribute("aria-disabled") === "true" && button.textContent === "Trying again…", label + " retry exposes disabled pending control");
      check(document.activeElement === button, label + " retry retains keyboard focus");
      check(requests.length === 3 && !currentRequest().options.headers, label + " repeated Retry starts exactly one unconditional GET");
      resolveLatest(undefined, '"recovered"'); await ready();
      check(hasColourMatches("light"), label + " explicit Retry recovers through real matcher");
      check(swatch(1).getAttribute("aria-pressed") === "true", label + " recovery does not replace selected swatch");
    }

    reset(); mount(); click(swatch(0));
    resolveLatest(catalogue([dark])); await ready();
    const previous = JSON.stringify(matches());
    click(swatch(1)); unchanged(); await failed();
    check(JSON.stringify(matches()) === previous, "Matching failure keeps usable grid and pagination");
    check(feedback() === "Colour matches didn't update. You're seeing the previous results.", "Changed-selection failure explicitly identifies stale results");
    check(swatch(1).getAttribute("aria-pressed") === "true", "Stale grid does not reset selection");
    click(retry());
    await until(() => node("[aria-busy=true]"), "Retry did not start loading colour matches");
    check(feedback() === "Trying again… You're seeing the previous results." && JSON.stringify(matches()) === previous, "Retry keeps previous grid and announces its stale condition");
    resolveLatest(undefined, '"recovered"'); await ready();
    check(hasColourMatches("light"), "Retry refreshes settled valid but stale catalogue after null match");
    check(requests.length === 4 && currentRequest().options.cache === "no-store" &&
      !currentRequest().options.headers, "Recovery bypasses browser cache and requests a body");

    reset(); mount(); click(swatch(0)); resolveLatest(catalogue([dark])); await ready();
    const beforeFailedRetry = JSON.stringify(matches());
    click(swatch(1)); unchanged(); await failed(); click(retry());
    currentRequest().reject(Error("refresh offline")); await failed();
    check(JSON.stringify(matches()) === beforeFailedRetry && feedback() === "Colour matches didn't update. You're seeing the previous results.", "Failed refresh keeps previous grid with explicit stale feedback");
    check(swatch(1).getAttribute("aria-pressed") === "true", "Failed refresh keeps selected swatch");
    click(retry()); resolveLatest(undefined, '"recovered"'); await ready();
    check(hasColourMatches("light") && requests.length === 5, "A second explicit Retry recovers retained results with one additional request");

    reset(); mount(); mount("independent.jpg", other);
    requests[0].reject(Error("offline")); requests[1].reject(Error("offline")); await failed(); await failed("other");
    click(retry()); click(retry("other"));
    check(requests.length === 4 && requests.slice(2).every(request => !request.options.headers),
      "Concurrent independent owners each request a recovery body");
    flushSync(() => root.render(null));
    resolveLatest(); await ready("other");
    requests[2].reject(Error("late recovery failure"));
    check(matches("other").length > 0, "Unmounting one consumer cannot cancel another consumer recovery");

    reset(); mount(); mount("independent.jpg", other);
    requests[0].reject(Error("offline")); requests[1].reject(Error("offline")); await failed(); await failed("other");
    click(retry()); resolveLatest(); await ready();
    click(retry("other")); resolveLatest(); await ready("other");
    check(requests.length === 4 && !currentRequest().options.headers,
      "Late explicit Retry requests a body even after another owner recovered");

    reset(); mount(); requests[0].reject(Error("offline")); await failed();
    click(retry()); click(swatch(1)); resolveLatest(undefined, '"recovered"'); await ready();
    requests[1].reject(Error("superseded recovery"));
    await wait(0);
    check(hasColourMatches("light") && !feedback(), "Swatch change during retry cannot restore stale results or errors");
    reset(); mount(); requests[0].reject(Error("offline")); await failed();
    click(retry()); mount("next.jpg"); resolveLatest(undefined, '"recovered"'); await ready();
    resolve(1, [], '"outdated"');
    await wait(0);
    check(!matches().includes("next.jpg") && matches().includes("first.jpg") && !feedback(), "Navigation during retry keeps latest photograph results");
    for (const success of [false, true]) {
      reset(); mount(); requests[0].reject(Error("offline")); await failed();
      click(retry()); mount("no-palette.jpg", root, []);
      if (success) resolve(1); else requests[1].reject(Error("late failure"));
      await wait(130);
      check(!node("[role=status]") && !node("article") && node("img"), "Late retry " + (success ? "success" : "failure") + " cannot restore unmounted gallery");
    }

    reset(); mount(); click(swatch(1)); resolveLatest(); await ready();
    mount("first.jpg", root, [dark.hex]);
    check(hero().disabled && swatch(0).getAttribute("aria-pressed") === "false",
      "Removing the selected colour on refresh resets the filter");
    await until(() => node("[aria-busy=true]"), "Replacement palette did not start validation");
    resolveLatest(catalogue([dark]), '"dark"'); await ready();
    check(hasColourMatches("dark"), "A replacement palette uses its current colours");
    mount();
    await until(() => node("[aria-busy=true]"), "Restored palette did not start validation");
    resolveLatest(); await ready();
    check(hero().disabled, "Restoring a colour does not select it again");

    const navigation = require("next/navigation");
    const { GalleryHistoryRefresh } = require("./gallery-history-refresh");
    const commit = path => {
      history.replaceState(null, "", path);
      navigation.pathname = location.pathname;
      navigation.searchParams = new URLSearchParams(location.search);
      flushSync(() => other.render(React.createElement(GalleryHistoryRefresh)));
    };
    const detail = "/gallery/first.jpg";
    reset(); commit(detail); mount(); click(swatch(0)); resolveLatest(); await ready();
    const retainedObserver = await paginationObserver();
    flushSync(() => retainedObserver.callback([{ isIntersecting: true }]));
    const restoredGrid = JSON.stringify(matches());
    const withdrawn = matches().find(name => name.startsWith("dark-"));
    const replaced = matches().find(name => name.startsWith("dark-") && name !== withdrawn);
    flushSync(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false })));
    check(requests.length === 2, "An ordinary pageshow does not start another validation");
    flushSync(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await until(() => requests.length === 3, "BFCache restoration did not start one validation");
    unchanged(); await ready();
    check(JSON.stringify(matches()) === restoredGrid &&
      swatch(0).getAttribute("aria-pressed") === "true",
    "A 304 on BFCache restoration preserves the selected swatch and revealed results");

    const beforeReselect = requests.length;
    click(swatch(0));
    check(requests.length === beforeReselect + 1, "Activating the selected colour checks for withdrawals");
    unchanged(); await ready();
    check(JSON.stringify(matches()) === restoredGrid, "An unchanged selection keeps the revealed results");

    click(swatch(1));
    const superseded = requests.length - 1;
    flushSync(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    check(requests[superseded].options.signal.aborted, "BFCache restoration supersedes a pre-return request");
    await until(() => requests.length === superseded + 2, "BFCache restoration did not replace the superseded request");
    resolveLatest(catalogue([dark])
      .filter(({ filename }) => filename !== withdrawn)
      .map(photo => photo.filename === replaced ? { ...photo, imageUrl: "/replacement.jpg" } : photo), '"withdrawal"');
    await failed();
    check(!matches().includes(replaced), "Reusing a filename cannot retain the withdrawn image");
    check(!matches().includes(withdrawn) && matches().length > 0 && hasColourMatches("dark"),
      "A withdrawal is removed from retained results even when the new palette cannot match the swatch");
    resolve(superseded, catalogue(), '"outdated"');
    await wait(0);
    check(!matches().includes(withdrawn) && swatch(1).getAttribute("aria-pressed") === "true",
      "Late pre-return data cannot restore a withdrawn result or change the selected swatch");

    reset(); mount(); resolve(0, [photo("first.jpg")]); await ready();
    check(feedback() === "No other photographs match." && !retry(), "Successful empty matches differ from failure");
    check(node("nav button") && node("img"), "Empty result keeps photograph and swatches usable");

    const intersectionObserver = window.IntersectionObserver;
    window.IntersectionObserver = undefined;
    try {
      reset(); mount(); click(swatch(0)); resolveLatest(); await ready();
      check(matches().length === 82 && hasColourMatches("dark"),
        "Without IntersectionObserver, every matching photograph remains available");
    } finally {
      window.IntersectionObserver = intersectionObserver;
    }

    navigation.router.refreshes.length = 0;
    const traverse = path => {
      history.replaceState(null, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    };
    commit(detail);
    flushSync(() => { traverse("/"); traverse(detail); });
    check(navigation.router.refreshes.join() === detail, "Rapid Back and Forward refresh the final destination");
    commit("/");
    check(navigation.router.refreshes.length === 1, "Ordinary navigation cannot consume an obsolete Back event");
    const tagged = "/?source=blue%20sky&tag=%2B&tag=two";
    flushSync(() => traverse(tagged));
    check(navigation.router.refreshes.length === 1, "Query restoration waits for the router commit");
    commit(tagged);
    check(navigation.router.refreshes.join() === [detail, tagged].join(), "Encoded and repeated query values refresh once");
    flushSync(() => { traverse("/"); traverse(tagged); });
    check(navigation.router.refreshes.join() === [detail, tagged, tagged].join(), "Rapid query traversal refreshes the final destination");
    flushSync(() => other.render(null));
    check(unexpectedFetches.length === 0, "Fixture makes no unexpected fetch calls");
    window.testResults = { passed: checks.length, checks };
  })().catch(error => {
    window.testResults = { failed: error.message, checks };
  }).finally(() => {
    document.getElementById("results").textContent = JSON.stringify(window.testResults, null, 2);
  });
}
