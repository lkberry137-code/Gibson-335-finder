// Gibson ES-335 Deal Radar Client Application
// Dual Hub Travel Engine: Hull HQ & Somerset
// Valuations, Fuel & Travel Math, Shipping vs Driving Comparisons, Dexterity Filters

let currentHub = "Hull";
let rawListings = [];
let selectedBrands = new Set(); // empty = all brands
let filteredModel = "all"; // "all" | "ES-335" | "ES-345"
let filteredFinish = "all"; // "all" | "Cherry" | "Sunburst" | "Natural" | "Ebony" | "Walnut" | "Custom"
let filteredSpec = "all"; // "all" | "Dot" | "Block" | "Figured" | "Satin" | "Custom Shop" | "Bigsby"
let filteredSource = "all"; // "all" | "indie" | "ebay" | "reverb" | "gumtree"
let filteredActivity = "all"; // "all" | "new" | "drops" | "stale"
let searchQuery = "";
let filteredDexterity = "right"; // "right" | "all" | "left"
let viewMode = "grid"; // "grid" | "table"
let showShortlistOnly = false;
let activePreset = null; // "under2k" | "local" | "vintage_era" | "save_direct" | "lightweight" | "drops" | null
let isRestoringFilters = false;
let lastScanTimestamp = null;
let lastRenderedListings = [];

const FILTER_STORAGE_KEY = "es335_filters_v1";

function saveFilterState() {
  try {
    const state = {
      currentHub,
      selectedBrands: [...selectedBrands],
      filteredModel,
      filteredFinish,
      filteredSpec,
      filteredSource,
      filteredActivity,
      filteredDexterity,
      viewMode,
      showShortlistOnly,
      activePreset,
      maxPrice: document.getElementById("priceSlider")?.value || "5000",
      mpg: document.getElementById("mpgSlider")?.value || "38",
      fuel: document.getElementById("fuelSlider")?.value || "1.42",
      drive: document.getElementById("driveSlider")?.value || "3",
      sort: document.getElementById("sortSelect")?.value || "true_cost_asc"
    };
    localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(state));
  } catch {}
  updateResetButtonVisibility();
}

function updateResetButtonVisibility() {
  const btn = document.getElementById("resetFiltersBtn");
  if (!btn) return;
  const maxPrice = Number(document.getElementById("priceSlider")?.value || 5000);
  const isDirty = (
    selectedBrands.size > 0 ||
    filteredModel !== "all" ||
    filteredFinish !== "all" ||
    filteredSpec !== "all" ||
    filteredSource !== "all" ||
    filteredActivity !== "all" ||
    filteredDexterity !== "right" ||
    showShortlistOnly ||
    Boolean(activePreset) ||
    Boolean(searchQuery) ||
    maxPrice < 5000
  );
  if (isDirty) btn.classList.remove("hidden");
  else btn.classList.add("hidden");
}

function formatRelativeScanTime(dateObj) {
  if (!dateObj || isNaN(dateObj.getTime())) return "Live UK feed active";
  const diffSec = Math.max(0, Math.floor((Date.now() - dateObj.getTime()) / 1000));
  if (diffSec < 60) return "Updated just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `Updated ${mins} min${mins === 1 ? "" : "s"} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Updated ${hrs}h ${mins % 60}m ago`;
  const days = Math.floor(hrs / 24);
  return `Updated ${days}d ago`;
}

function updateMarketPulse(enriched) {
  const scanEl = document.getElementById("pulseLastScan");
  const medEl = document.getElementById("pulseMedian");
  const cheapEl = document.getElementById("pulseCheapestGibson");
  const dropsEl = document.getElementById("pulseDrops");

  if (scanEl) {
    scanEl.textContent = formatRelativeScanTime(lastScanTimestamp);
    if (lastScanTimestamp && !isNaN(lastScanTimestamp.getTime())) {
      scanEl.title = `Last refreshed: ${lastScanTimestamp.toLocaleString()}`;
    }
  }

  const prices = enriched.map(i => Number(i.price || 0)).filter(p => p > 0).sort((a, b) => a - b);
  if (medEl) {
    if (prices.length === 0) {
      medEl.textContent = "—";
    } else {
      const mid = Math.floor(prices.length / 2);
      const med = prices.length % 2 === 0 ? (prices[mid - 1] + prices[mid]) / 2 : prices[mid];
      medEl.textContent = `£${Math.round(med).toLocaleString()}`;
    }
  }

  if (cheapEl) {
    const gibsons = enriched.filter(i =>
      (i.brand_tier || "").toLowerCase().includes("gibson usa") &&
      !i.fake_risk &&
      !i.is_auction &&
      Number(i.price || 0) > 0
    );
    if (gibsons.length > 0) {
      const best = gibsons.reduce((a, b) => (a.price < b.price ? a : b));
      cheapEl.textContent = `£${Math.round(best.price).toLocaleString()}`;
      cheapEl.title = `${best.title} (${best.source})`;
    } else {
      cheapEl.textContent = "—";
      cheapEl.title = "";
    }
  }

  if (dropsEl) {
    const dropCount = enriched.filter(i => Number(i.price_drop || 0) > 0).length;
    dropsEl.textContent = String(dropCount);
  }
}

function renderPriceHistoryHtml(item) {
  const hist = Array.isArray(item.price_history) ? item.price_history : [];
  if (hist.length < 2) return "";
  const trail = hist.map((pt, idx) => {
    const isLast = idx === hist.length - 1;
    const cls = isLast ? "text-emerald-400 font-semibold" : "text-muted-foreground";
    return `<span class="${cls}" title="${escapeQuotes(pt.date || '')}">£${Math.round(Number(pt.price)).toLocaleString()}</span>`;
  }).join('<span class="text-border mx-1">→</span>');
  return `<div class="text-[10px] text-muted-foreground flex flex-wrap items-center gap-y-0.5 tabular-nums"><span class="mr-1.5 text-muted-foreground/80">Price trail:</span>${trail}</div>`;
}
let ukMapInstance = null;
let ukMapLayerGroup = null;

// Persisted Shortlist, Hidden, Notes & Manual Import Sets (localStorage)
let shortlistedIds = new Set(JSON.parse(localStorage.getItem("es335_shortlist") || "[]"));
let hiddenIds = new Set(JSON.parse(localStorage.getItem("es335_hidden") || "[]"));
let guitarNotes = (() => {
  try {
    const parsed = JSON.parse(localStorage.getItem("es335_notes_v1") || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
})();

function saveGuitarNote(id, text) {
  const clean = (text || "").trim();
  if (clean) guitarNotes[id] = text;
  else delete guitarNotes[id];
  try {
    localStorage.setItem("es335_notes_v1", JSON.stringify(guitarNotes));
  } catch {}
}

function getLocalImports() {
  try {
    const parsed = JSON.parse(localStorage.getItem("es335_manual_imports") || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalImport(item) {
  if (!item || !item.id) return;
  const current = getLocalImports().filter(d => d.id !== item.id);
  current.unshift(item);
  localStorage.setItem("es335_manual_imports", JSON.stringify(current.slice(0, 50)));
}

function mergeLocalImports(serverDeals) {
  const localImports = getLocalImports();
  if (localImports.length === 0) return serverDeals;
  const serverIds = new Set(serverDeals.map(d => d.id));
  const extra = localImports.filter(d => d && d.id && !serverIds.has(d.id));
  return [...extra, ...serverDeals];
}

function saveUserSets() {
  localStorage.setItem("es335_shortlist", JSON.stringify([...shortlistedIds]));
  localStorage.setItem("es335_hidden", JSON.stringify([...hiddenIds]));
  updateShortlistHiddenUI();
}

function updateShortlistHiddenUI() {
  const slCount = document.getElementById("shortlistCount");
  if (slCount) slCount.textContent = shortlistedIds.size;
  const cmpBtn = document.getElementById("openCompareBtn");
  const cmpCount = document.getElementById("compareCount");
  if (cmpCount) cmpCount.textContent = shortlistedIds.size;
  if (cmpBtn) {
    if (shortlistedIds.size > 0) cmpBtn.classList.remove("hidden");
    else cmpBtn.classList.add("hidden");
  }
  const hdBtn = document.getElementById("restoreHiddenBtn");
  const hdCount = document.getElementById("hiddenCount");
  if (hdCount) hdCount.textContent = hiddenIds.size;
  if (hdBtn) {
    if (hiddenIds.size > 0) hdBtn.classList.remove("hidden");
    else hdBtn.classList.add("hidden");
  }
}

function toggleShortlist(id) {
  if (shortlistedIds.has(id)) {
    shortlistedIds.delete(id);
    showToast("Removed from Shortlist");
  } else {
    shortlistedIds.add(id);
    showToast("Saved to Shortlist");
  }
  saveUserSets();
  renderListings();
}

function hideListing(id) {
  hiddenIds.add(id);
  shortlistedIds.delete(id);
  saveUserSets();
  const remainingManual = getLocalImports().filter(d => d.id !== id);
  localStorage.setItem("es335_manual_imports", JSON.stringify(remainingManual));
  if (!window.location.hostname.includes("github.io")) {
    fetch(`/api/remove_deal?id=${encodeURIComponent(id)}`).catch(() => {});
  }
  showToast("Removed from feed (click Restore anytime to bring back)");
  renderListings();
}

function restoreHiddenListings() {
  hiddenIds.clear();
  saveUserSets();
  showToast("All hidden listings restored");
  renderListings();
}

// Base coordinates for hubs
const HUBS = {
  Hull: { name: "Hull HQ", postcode: "HU1 1AA", lat: 53.7457, lng: -0.3367, maxHours: 3.0 },
  Somerset: { name: "Somerset Base", postcode: "TA8 1PE", lat: 51.2383, lng: -2.9972, maxHours: 1.5 }
};

// UK Imperial gallons conversion factor
const LITRES_PER_GALLON = 4.54609;

// Fallback seed data in case file is opened directly as file:// or API is offline
const FALLBACK_LISTINGS = [
  {
    "id": "peach_1995_dot",
    "title": "Gibson ES-335 Dot Reissue 1995 Sunburst (Good Wood Era)",
    "price": 1950.0,
    "source": "Peach Guitars",
    "url": "https://www.peachguitars.com/guitars/pre-owned-guitars/?search=335",
    "image_url": "https://images.unsplash.com/photo-1550291652-6ea9114a47b1?w=600&auto=format&fit=crop",
    "postcode": "CO4 9QP",
    "coords": [51.9056, 0.9419],
    "brand_tier": "Gibson USA Standard",
    "year": 1995,
    "era_badge": "⭐ GOOD WOOD (90s)",
    "era_boost": 1.0,
    "era_notes": "Honduran mahogany, dark rosewood board, early '57 Classic PAFs.",
    "has_case": true,
    "has_repair": false,
    "is_left_handed": false,
    "shipping_available": true,
    "shipping_cost": 0.0,
    "shipping_carrier": "Free Insured Next-Day UK Delivery"
  },
  {
    "id": "coda_2016_memphis",
    "title": "Gibson Memphis ES-335 2016 Figured Cherry",
    "price": 2095.0,
    "source": "Coda Music",
    "url": "https://www.coda-music.com/catalogsearch/result/?q=gibson+335",
    "image_url": "https://images.unsplash.com/photo-1564186763535-ebb21ef5277f?w=600&auto=format&fit=crop",
    "postcode": "SG6 2AL",
    "coords": [51.9772, -0.2285],
    "brand_tier": "Gibson USA Standard",
    "year": 2016,
    "era_badge": "🎖️ MEMPHIS PEAK (13-18)",
    "era_boost": 0.5,
    "era_notes": "Adirondack spruce quartered bracing, unpotted MHS PAF pickups.",
    "has_case": true,
    "has_repair": false,
    "is_left_handed": false,
    "shipping_available": true,
    "shipping_cost": 15.0,
    "shipping_carrier": "Seller UK Postage: £15.00"
  },
  {
    "id": "jordan_2022_original",
    "title": "Gibson ES-335 Original Collection 2022 Vintage Burst",
    "price": 2199.0,
    "source": "Jordan Guitars",
    "url": "https://jordanguitars.co.uk/search?type=product&q=335",
    "image_url": "https://images.unsplash.com/photo-1525201548942-d8732f6617a0?w=600&auto=format&fit=crop",
    "postcode": "NR1 1AA",
    "coords": [52.6284, 1.2996],
    "brand_tier": "Gibson USA Standard",
    "year": 2022,
    "era_badge": "🛡️ MODERN NASHVILLE",
    "era_boost": 0.0,
    "era_notes": "Calibrated T-Type humbuckers, hand-wired with Orange Drop caps.",
    "has_case": true,
    "has_repair": false,
    "is_left_handed": false,
    "shipping_available": true,
    "shipping_cost": 0.0,
    "shipping_carrier": "Free Insured Next-Day UK Delivery"
  },
  {
    "id": "bonners_lh_cherry",
    "title": "Gibson ES-335 (Left-handed); Sixties Cherry",
    "price": 2665.83,
    "source": "Bonners Music",
    "url": "https://reverb.com/item/87073449-gibson-es-335-left-handed-sixties-cherry",
    "image_url": "https://rvb-img.reverb.com/i/s--AYVG1P_t--/quality=medium-low,height=800,width=800,fit=contain/fcb98142-39b5-4324-b331-d41f563f8e06.jpg",
    "postcode": "B1 1AA",
    "coords": [52.4772, -1.8986],
    "brand_tier": "Gibson USA Standard",
    "year": 2021,
    "era_badge": "🛡️ MODERN NASHVILLE",
    "era_boost": 0.0,
    "era_notes": "Authentic Left-handed factory spec. Calibrated T-Types, Grover Rotomatics.",
    "has_case": true,
    "has_repair": false,
    "is_left_handed": true,
    "shipping_available": true,
    "shipping_cost": 0.0,
    "shipping_carrier": "Free Insured Next-Day UK Delivery"
  },
  {
    "id": "private_obg_1993",
    "title": "Orville by Gibson ES-335 Dot 1993 Terada MIJ (Nitro & '57 Classics)",
    "price": 1200.0,
    "source": "Reverb UK Private",
    "url": "https://reverb.com/uk/marketplace?query=orville%20by%20gibson%20335",
    "image_url": "https://images.unsplash.com/photo-1516924962500-2b4b3b99ea02?w=600&auto=format&fit=crop",
    "postcode": "LS1 1AA",
    "coords": [53.7960, -1.5478],
    "brand_tier": "Orville by Gibson",
    "year": 1993,
    "era_badge": "⭐ GOOD WOOD (90s)",
    "era_boost": 1.0,
    "era_notes": "Original nitro finish, fret-edge binding, USA pickups from factory.",
    "has_case": true,
    "has_repair": false,
    "is_left_handed": false,
    "shipping_available": true,
    "shipping_cost": 30.0,
    "shipping_carrier": "Tracked & Insured Courier (£30)"
  },
  {
    "id": "gumtree_bozeman_2002",
    "title": "Gibson ES-335 Dot (2002 Bozeman Plant MT USA)",
    "price": 1650.0,
    "source": "Gumtree (Liverpool)",
    "url": "https://www.gumtree.com/p/guitar-instrument/gibson-es335-/1511012969",
    "image_url": "https://img.gumtree.com/ePR8PyKf84wPHx7_RYmEag/d2aea4753ec64a9f8f_5b50cb47b960/86",
    "postcode": "L1 8JQ",
    "coords": [53.4045, -2.9871],
    "brand_tier": "Gibson USA Standard",
    "year": 2002,
    "era_badge": "🛡️ 2002 MODEL",
    "era_boost": 0.0,
    "era_notes": "Bozeman USA plant production, fitted with Gibson TP6 fine tuner, Kluson waffle backs.",
    "has_case": true,
    "has_repair": false,
    "is_left_handed": false,
    "shipping_available": false,
    "shipping_cost": 0.0,
    "shipping_carrier": "Collection in Person Only"
  },
  {
    "id": "private_heritage_535",
    "title": "Heritage H-535 Semi-Hollow 2018 Kalamazoo Sunburst",
    "price": 1495.0,
    "source": "Gumtree Bristol",
    "url": "https://www.gumtree.com/search?search_category=guitar&q=heritage+535",
    "image_url": "https://images.unsplash.com/photo-1550291652-6ea9114a47b1?w=600&auto=format&fit=crop",
    "postcode": "BS1 1AA",
    "coords": [51.4545, -2.5879],
    "brand_tier": "Heritage H-535",
    "year": 2018,
    "era_badge": "📅 2018",
    "era_boost": 0.0,
    "era_notes": "Seymour Duncan '59 set, built in historic 225 Parsons St factory.",
    "has_case": true,
    "has_repair": false,
    "is_left_handed": false,
    "shipping_available": true,
    "shipping_cost": 25.0,
    "shipping_carrier": "Insured Courier (£25)"
  },
  {
    "id": "inbloom_2011_player",
    "title": "Gibson ES-335 Dot 2011 Cherry Red (Headstock Smile Repair)",
    "price": 1450.0,
    "source": "In Bloom Guitars",
    "url": "https://inbloomguitars.co.uk/search?q=335",
    "image_url": "https://images.unsplash.com/photo-1564186763535-ebb21ef5277f?w=600&auto=format&fit=crop",
    "postcode": "RG1 1DN",
    "coords": [51.4543, -0.9781],
    "brand_tier": "Gibson USA Standard",
    "year": 2011,
    "era_badge": "📅 2011",
    "era_boost": 0.0,
    "era_notes": "Professional luthier cleat & refinish. Plays clean with rock solid stability.",
    "has_case": true,
    "has_repair": true,
    "is_left_handed": false,
    "shipping_available": true,
    "shipping_cost": 25.0,
    "shipping_carrier": "Insured 24h Courier (£25)"
  },
  {
    "id": "tokai_es160_2017",
    "title": "Tokai Japan ES-160 Vintage Natural Flame (Gig Bag Only)",
    "price": 1050.0,
    "source": "Guitar Village",
    "url": "https://guitarvillage.co.uk/?s=tokai+335&post_type=product",
    "image_url": "https://images.unsplash.com/photo-1525201548942-d8732f6617a0?w=600&auto=format&fit=crop",
    "postcode": "GU9 7ND",
    "coords": [51.2141, -0.7984],
    "brand_tier": "Tokai Japan",
    "year": 2017,
    "era_badge": "📅 2017",
    "era_boost": 0.0,
    "era_notes": "PAF-Vintage MK2 pickups, bone nut, lacquer. Comes in padded gig bag.",
    "has_case": false,
    "has_repair": false,
    "is_left_handed": false,
    "shipping_available": true,
    "shipping_cost": 25.0,
    "shipping_carrier": "Insured 24h Courier (£25)"
  }
];

// Distance math (Haversine in miles)
function haversineMiles(lat1, lon1, lat2, lon2) {
  const R = 3958.8;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// Compute dynamic metrics based on sliders & current hub
function computeListingMetrics(listing, mpg, fuelPrice, maxDriveHours) {
  const hub = HUBS[currentHub];
  let oneWayMiles = 0;
  let roundTripMiles = 0;
  let driveHours = 0;
  let fuelCost = 0;

  const hasKnownLocation = Boolean(listing.coords && listing.coords.length === 2 && !String(listing.postcode || "").toUpperCase().includes("TBC"));

  if (hasKnownLocation) {
    const direct = haversineMiles(hub.lat, hub.lng, listing.coords[0], listing.coords[1]);
    oneWayMiles = Math.round(direct * 1.25); // 1.25 UK road network winding factor
    roundTripMiles = oneWayMiles * 2;
    driveHours = parseFloat((oneWayMiles / 50.0).toFixed(1)); // 50mph UK average road speed
    
    const gallons = roundTripMiles / mpg;
    const litres = gallons * LITRES_PER_GALLON;
    fuelCost = Math.round(litres * fuelPrice);
  }

  // Case Penalty (£150 if no hard case included)
  const casePenalty = listing.has_case ? 0 : 150;

  // Road Trip Landed Cost
  const landedDriveCost = Math.round(listing.price + fuelCost + casePenalty);

  // Shipping / Delivery Parameters (Scraped directly from seller's listing)
  const shippingAvailable = Boolean(listing.shipping_available);
  const shippingCost = listing.shipping_cost !== undefined ? Number(listing.shipping_cost) : 0.0;
  const shippingCarrier = listing.shipping_carrier || (shippingAvailable ? (shippingCost === 0 ? "Seller Free UK Delivery" : `Seller Postage: £${shippingCost.toFixed(2)}`) : "Collection in Person Only");
  const landedShipCost = shippingAvailable ? Math.round(listing.price + shippingCost + casePenalty) : null;

  // Cheaper Option Comparison & Savings
  let cheaperMethod = "drive";
  let cheaperMethodLabel = "Road Trip";
  let cheaperText = "";
  let cheaperCalloutClass = "";
  let cheaperIcon = "car";
  let bestLandedCost = landedDriveCost;
  let savings = 0;

  if (!hasKnownLocation) {
    if (shippingAvailable) {
      cheaperMethod = "ship";
      savings = 0;
      cheaperMethodLabel = "Seller Delivery";
      cheaperText = `Exact UK town not listed — Seller Delivery (${shippingCost === 0 ? 'FREE' : '£' + shippingCost.toFixed(2)})`;
      cheaperCalloutClass = "bg-emerald-500/10 text-emerald-300 border border-emerald-500/25";
      cheaperIcon = "package";
      bestLandedCost = landedShipCost;
    } else {
      cheaperMethod = "drive_only";
      savings = 0;
      cheaperMethodLabel = "Location TBC";
      cheaperText = "Exact UK town not listed on marketplace — ask seller for postcode";
      cheaperCalloutClass = "bg-secondary text-muted-foreground border border-border";
      cheaperIcon = "map-pin";
      bestLandedCost = landedDriveCost;
    }
  } else if (shippingAvailable) {
    if (fuelCost < shippingCost) {
      cheaperMethod = "drive";
      savings = Math.round(shippingCost - fuelCost);
      cheaperMethodLabel = "Road Trip";
      cheaperText = `Road trip saves £${savings} vs £${shippingCost.toFixed(2)} postage (+ in-person check)`;
      cheaperCalloutClass = "bg-primary/10 text-primary border border-primary/25";
      cheaperIcon = "car";
      bestLandedCost = landedDriveCost;
    } else if (shippingCost < fuelCost) {
      cheaperMethod = "ship";
      savings = Math.round(fuelCost - shippingCost);
      cheaperMethodLabel = "Seller Delivery";
      cheaperText = `Delivery (${shippingCost === 0 ? 'FREE' : '£' + shippingCost.toFixed(2)}) saves £${savings} vs petrol`;
      cheaperCalloutClass = "bg-emerald-500/10 text-emerald-300 border border-emerald-500/25";
      cheaperIcon = "package";
      bestLandedCost = landedShipCost;
    } else {
      cheaperMethod = "equal";
      savings = 0;
      cheaperMethodLabel = "Drive or Deliver";
      cheaperText = `Identical cost (£${fuelCost}) — road trip allows in-person testing`;
      cheaperCalloutClass = "bg-secondary text-foreground/80 border border-border";
      cheaperIcon = "scale";
      bestLandedCost = landedDriveCost;
    }
  } else {
    cheaperMethod = "drive_only";
    savings = 0;
    cheaperMethodLabel = "Collection Only";
    cheaperText = `Collection in person only (no seller delivery listed)`;
    cheaperCalloutClass = "bg-secondary text-muted-foreground border border-border";
    cheaperIcon = "car";
    bestLandedCost = landedDriveCost;
  }

  // True Landed Cost is defined as the best (most economical) route
  const trueLandedCost = bestLandedCost;

  // Left-Handed Detection
  const isLefty = (listing.is_left_handed !== undefined)
    ? Boolean(listing.is_left_handed)
    : /\b(left[\s-]?hand(ed)?|lh|lefty|southpaw)\b/i.test(`${listing.title} ${listing.era_notes || ''}`);

  // Model Family & Satin Finish Detection (ES-345 vs ES-335, Satin entry-tier vs Standard Gloss)
  const is345 = (listing.model_family === "ES-345") || /\b(es[\s-]?345|345)\b/i.test(listing.title || "");
  const isSatin = Boolean(listing.is_satin) || (Array.isArray(listing.spec_tags) && listing.spec_tags.includes("Satin")) || /\bsatin\b/i.test(listing.title || "");
  const isGibsonStandardOrCS = listing.brand_tier.includes("Gibson USA") || listing.brand_tier.includes("Gibson Custom");

  // Grade Evaluation (shadcn Vintage Sunburst Badges)
  let grade = "B";
  let gradePillClass = "bg-secondary/95 text-foreground border border-border font-semibold";
  let verdict = "Grade B • Fair Buy";
  let notes = "Good candidate for negotiation.";

  // Exceeds travel cap check (allow up to 4.5h for Holy Grail steals)
  const isGrailCandidate = is345
    ? (isGibsonStandardOrCS && (trueLandedCost <= 2300 || (trueLandedCost <= 2350 && (listing.era_boost || 0) >= 1.0)))
    : (isSatin
        ? (listing.brand_tier.includes("Gibson USA") && trueLandedCost <= 1600)
        : (listing.brand_tier.includes("Gibson USA") && (trueLandedCost <= 2000 || (trueLandedCost <= 2050 && (listing.era_boost || 0) >= 1.0))));
  const effectiveMaxHours = isGrailCandidate ? 4.5 : maxDriveHours;

  if (driveHours > effectiveMaxHours && !shippingAvailable) {
    grade = "C";
    gradePillClass = "bg-background/90 text-muted-foreground border border-border font-medium";
    verdict = "Too Far";
    notes = `Drive time (${driveHours}h) exceeds the current ${effectiveMaxHours}h radius limit, and seller does not offer shipping.`;
  } else if (listing.has_repair) {
    if (trueLandedCost <= 1450) {
      grade = "B+";
      gradePillClass = "bg-primary text-primary-foreground font-semibold";
      verdict = "Fair Repaired Player";
      notes = "Priced well for a repaired neck (−35% market value). Great player grade.";
    } else {
      grade = "C";
      gradePillClass = "bg-cherry/90 text-white border border-cherry font-semibold";
      verdict = "Caution • Overpriced Repair";
      notes = `Repaired guitar landed at £${trueLandedCost}; above £1,450 safe threshold.`;
    }
  } else if (is345 && isGibsonStandardOrCS) {
    if (trueLandedCost < 2300 || (trueLandedCost <= 2350 && (listing.era_boost || 0) >= 1.0)) {
      grade = "A+";
      gradePillClass = "bg-emerald-500 text-background font-bold shadow-sm";
      verdict = "Grade A+ • Holy Grail";
      notes = `True landed at £${trueLandedCost}. Rare sub-£2.3k threshold for authentic Gibson ES-345.`;
    } else if (trueLandedCost <= 2500) {
      grade = "A";
      gradePillClass = "bg-primary text-primary-foreground font-bold shadow-sm";
      verdict = "Grade A • Prime Target";
      notes = `Landed at £${trueLandedCost}. Below the £2,550 ES-345 market floor.`;
    } else if (trueLandedCost <= 2750) {
      grade = "B+";
      gradePillClass = "bg-card/95 text-foreground border border-primary/40 font-semibold";
      verdict = "Grade B+ • Solid Buy";
      notes = "Fair ES-345 market price. Very solid pick.";
    } else {
      grade = "B";
      gradePillClass = "bg-background/90 text-muted-foreground border border-border font-medium";
      verdict = "Grade B • Make Offer";
      notes = "Slightly high for travel pickup. Negotiate a travel discount.";
    }
  } else if (listing.brand_tier.includes("Gibson USA") && isSatin) {
    if (trueLandedCost <= 1600) {
      grade = "A+";
      gradePillClass = "bg-emerald-500 text-background font-bold shadow-sm";
      verdict = "Grade A+ • Satin Steal";
      notes = `Satin finish landed at £${trueLandedCost}. Right in the £1,500–£1,600 steal zone!`;
    } else if (trueLandedCost <= 1750) {
      grade = "A";
      gradePillClass = "bg-primary text-primary-foreground font-bold shadow-sm";
      verdict = "Grade A • Good Satin";
      notes = `Satin finish landed at £${trueLandedCost}. Strong value if you're happy with Satin over Gloss.`;
    } else if (trueLandedCost <= 1950) {
      grade = "B+";
      gradePillClass = "bg-card/95 text-foreground border border-primary/40 font-semibold";
      verdict = "Grade B+ • Fair Satin";
      notes = "Typical used Satin price — Standard Gloss ES-335s start around £2,000.";
    } else if (trueLandedCost <= 2150) {
      grade = "B";
      gradePillClass = "bg-background/90 text-muted-foreground border border-border font-medium";
      verdict = "Grade B • High for Satin";
      notes = "Priced close to Standard Gloss territory — aim to negotiate down toward £1,600–£1,700.";
    } else {
      grade = "C";
      gradePillClass = "bg-background/90 text-muted-foreground border border-border font-medium";
      verdict = "Grade C • Overpriced Satin";
      notes = `Satin finish landed at £${trueLandedCost} — you can buy a Standard Gloss ES-335 for this price.`;
    }
  } else if (listing.brand_tier.includes("Gibson USA")) {
    if (trueLandedCost < 2000 || (trueLandedCost <= 2050 && (listing.era_boost || 0) >= 1.0)) {
      grade = "A+";
      gradePillClass = "bg-emerald-500 text-background font-bold shadow-sm";
      verdict = "Grade A+ • Holy Grail";
      notes = `True landed at £${trueLandedCost}. Rare sub-£2k threshold for authentic Gibson USA ES-335.`;
    } else if (trueLandedCost <= 2150) {
      grade = "A";
      gradePillClass = "bg-primary text-primary-foreground font-bold shadow-sm";
      verdict = "Grade A • Prime Target";
      notes = `Landed at £${trueLandedCost}. Below the £2,200 standard market floor.`;
    } else if (trueLandedCost <= 2350) {
      grade = "B+";
      gradePillClass = "bg-card/95 text-foreground border border-primary/40 font-semibold";
      verdict = "Grade B+ • Solid Buy";
      notes = "Fair market price. Very solid pick.";
    } else {
      grade = "B";
      gradePillClass = "bg-background/90 text-muted-foreground border border-border font-medium";
      verdict = "Grade B • Make Offer";
      notes = "Slightly high for travel pickup. Negotiate a travel discount.";
    }
  } else if (listing.brand_tier.includes("Orville")) {
    if (trueLandedCost <= 1250) {
      grade = "A+";
      gradePillClass = "bg-emerald-500 text-background font-bold";
      verdict = "Grade A+ • Orville Steal";
      notes = `Landed at £${trueLandedCost}. Top Terada/FujiGen build at a steal price.`;
    } else if (trueLandedCost <= 1500) {
      grade = "A";
      gradePillClass = "bg-primary text-primary-foreground font-bold";
      verdict = "Grade A • Fair Orville";
      notes = "Great alternative to modern Gibson with vintage specs.";
    } else {
      grade = "B";
      gradePillClass = "bg-background/90 text-muted-foreground border border-border font-medium";
      verdict = "Grade B";
      notes = "Over £1,500 approaches Gibson USA territory.";
    }
  } else if (listing.brand_tier.includes("Heritage")) {
    if (trueLandedCost <= 1550) {
      grade = "A+";
      gradePillClass = "bg-emerald-500 text-background font-bold";
      verdict = "Grade A+ • Kalamazoo Steal";
      notes = "Built in historic Gibson Parsons St factory by original luthiers.";
    } else {
      grade = "A";
      gradePillClass = "bg-primary text-primary-foreground font-bold";
      verdict = "Grade A • Kalamazoo Craft";
      notes = "Outstanding build quality and Seymour Duncan pickups.";
    }
  } else if (listing.brand_tier.includes("Tokai")) {
    if (trueLandedCost <= 1100) {
      grade = "A+";
      gradePillClass = "bg-emerald-500 text-background font-bold";
      verdict = "Grade A+ • Tokai MIJ";
      notes = "Exceptional Japanese semi-hollow construction.";
    } else {
      grade = "A";
      gradePillClass = "bg-primary text-primary-foreground font-bold";
      verdict = "Grade A • Fair Tokai";
      notes = "Solid Japanese vintage-spec alternative.";
    }
  }

  // Recommended Offer amounts
  const suggestedDriveOffer = Math.max(Math.round((listing.price - fuelCost - 50) / 25) * 25, Math.round(listing.price * 0.88));
  const suggestedShipOffer = Math.max(Math.round((listing.price * 0.92) / 25) * 25, Math.round(listing.price * 0.88));

  return {
    hasKnownLocation,
    oneWayMiles,
    roundTripMiles,
    driveHours,
    fuelCost,
    casePenalty,
    landedDriveCost,
    shippingAvailable,
    shippingCost,
    shippingCarrier,
    landedShipCost,
    cheaperMethod,
    cheaperMethodLabel,
    cheaperText,
    cheaperCalloutClass,
    cheaperIcon,
    savings,
    bestLandedCost,
    trueLandedCost,
    isLefty,
    is345,
    isSatin,
    grade,
    gradePillClass,
    verdict,
    notes,
    suggestedDriveOffer,
    suggestedShipOffer
  };
}

// Render Listings into DOM
function renderListings() {
  const container = document.getElementById("listingsGrid");
  const priceSlider = document.getElementById("priceSlider");
  const maxPrice = priceSlider ? parseFloat(priceSlider.value) : 5000;
  const mpg = parseFloat(document.getElementById("mpgSlider").value);
  const fuelPrice = parseFloat(document.getElementById("fuelSlider").value);
  const maxDriveHours = parseFloat(document.getElementById("driveSlider").value);
  const sortMode = document.getElementById("sortSelect").value;
  if (!isRestoringFilters) saveFilterState();

  // 1. Filter listings by Brand & Max Price
  let activeListings = rawListings.filter(item => {
    // Strictly exclude any Epiphone models unless Elitist MIJ
    const titleLow = (item.title || "").toLowerCase();
    const brandLow = (item.brand_tier || "").toLowerCase();
    if (brandLow.includes("epiphone") || (titleLow.includes("epiphone") && !titleLow.includes("elitist"))) {
      return false;
    }

    // Strictly exclude non-335 Tokai models (Love Rock, Goldstar, LS/ULS/LC solid bodies)
    if (brandLow.includes("tokai") || titleLow.includes("tokai")) {
      if (/(love rock|goldstar|breezysound|silver star|springy sound|talbo|reborn|\b(u?ls|lc|sg|lp|st|te)[\s-]?\d{2,3})/i.test(titleLow)) {
        return false;
      }
      if (!/(\bes[\s-]?\d{2,3}|335|semi)/i.test(titleLow)) {
        return false;
      }
    }

    // Brand filter (multi-select; empty set = All)
    if (selectedBrands.size > 0) {
      const matchesAnyBrand = [...selectedBrands].some(b => brandLow.includes(b.toLowerCase()));
      if (!matchesAnyBrand) return false;
    }

    // Model Family filter (ES-335 vs ES-345)
    const is345Item = (item.model_family === "ES-345") || /\b(es[\s-]?345|345)\b/i.test(item.title || "");
    if (filteredModel === "ES-345" && !is345Item) return false;
    if (filteredModel === "ES-335" && is345Item) return false;

    // Finish filter
    if (filteredFinish !== "all") {
      let fin = item.finish || "";
      if (!fin) {
        if (/\b(cherry|wine red|antique red|watermelon)\b/i.test(titleLow)) fin = "Cherry";
        else if (/\b(sunburst|burst|iced tea|ice tea|tobacco)\b/i.test(titleLow)) fin = "Sunburst";
        else if (/\b(natural|blonde|blond)\b/i.test(titleLow)) fin = "Natural";
        else if (/\b(ebony|black)\b/i.test(titleLow)) fin = "Ebony";
        else if (/\b(walnut|brown)\b/i.test(titleLow)) fin = "Walnut";
        else if (/\b(pelham|blue|green|olive|gold|silver|white|cream|ivory|burgundy)\b/i.test(titleLow)) fin = "Custom";
      }
      if (fin !== filteredFinish) return false;
    }

    // Spec filter (Gloss Only / Satin / Dot / Block / Figured / Custom Shop / Bigsby)
    if (filteredSpec !== "all") {
      const tags = Array.isArray(item.spec_tags) ? item.spec_tags : [];
      const itemIsSatin = Boolean(item.is_satin) || tags.includes("Satin") || /\bsatin\b/i.test(titleLow);
      if (filteredSpec === "Gloss") {
        if (itemIsSatin) return false;
      } else {
        const hasTag = tags.includes(filteredSpec) || (
          (filteredSpec === "Dot" && /\bdot\b/i.test(titleLow)) ||
          (filteredSpec === "Block" && /\bblock\b/i.test(titleLow)) ||
          (filteredSpec === "Figured" && /\b(figured|flame|flamed|aaa|quilt)\b/i.test(titleLow)) ||
          (filteredSpec === "Satin" && itemIsSatin) ||
          (filteredSpec === "Custom Shop" && /\b(custom shop|historic|reissue|murphy|vos)\b/i.test(titleLow)) ||
          (filteredSpec === "Bigsby" && /\bbigsby\b/i.test(titleLow))
        );
        if (!hasTag) return false;
      }
    }

    // Source filter (Indie Shops / eBay UK / Reverb / Gumtree / Facebook)
    if (filteredSource !== "all") {
      const idStr = (item.id || "").toLowerCase();
      const srcStr = (item.source || "").toLowerCase();
      if (filteredSource === "indie" && !idStr.startsWith("indie_") && item.source_type !== "indie") return false;
      if (filteredSource === "ebay" && !idStr.startsWith("ebay_") && !srcStr.includes("ebay")) return false;
      if (filteredSource === "reverb" && !idStr.startsWith("reverb_")) return false;
      if (filteredSource === "gumtree" && !idStr.startsWith("gumtree_") && !srcStr.includes("gumtree")) return false;
      if (filteredSource === "facebook" && !idStr.startsWith("fb_") && !srcStr.includes("facebook")) return false;
    }

    // Keyword Search filter
    if (searchQuery) {
      const haystack = `${item.title || ""} ${item.source || ""} ${item.brand_tier || ""} ${item.era_badge || ""} ${item.postcode || ""} ${item.year || ""}`.toLowerCase();
      if (!haystack.includes(searchQuery)) return false;
    }

    // Hidden & Shortlist filters
    if (hiddenIds.has(item.id)) return false;
    if (showShortlistOnly && !shortlistedIds.has(item.id)) return false;

    // Activity filter (New Today / Price Drops / 30+ Days on Market)
    if (filteredActivity === "new" && !item.is_new_today) return false;
    if (filteredActivity === "drops" && !(Number(item.price_drop || 0) > 0)) return false;
    if (filteredActivity === "stale" && !(Number(item.days_on_market || 0) >= 30)) return false;

    // Quick View Preset filters
    if (activePreset === "vintage_era") {
      const eb = (item.era_badge || "").toUpperCase();
      if (!eb.includes("GOOD WOOD") && !eb.includes("MEMPHIS")) return false;
    }
    if (activePreset === "save_direct" && !(Number(item.direct_savings || 0) >= 25)) return false;
    if (activePreset === "lightweight" && !(typeof item.weight_lbs === "number" && item.weight_lbs < 8.0)) return false;

    // Max Asking Price filter (slider values < 5000 restrict the price)
    if (maxPrice < 5000 && item.price > maxPrice) {
      return false;
    }

    return true;
  });

  // 2. Calculate metrics for each listing
  let enriched = activeListings.map(item => {
    const metrics = computeListingMetrics(item, mpg, fuelPrice, maxDriveHours);
    return { ...item, metrics };
  });

  // Local < 90m drive preset filter (uses live hub driveHours)
  if (activePreset === "local") {
    enriched = enriched.filter(item => item.metrics.hasKnownLocation && item.metrics.driveHours <= 1.5);
  }

  // 3. Filter by Dexterity (Left-Handed vs Right-Handed)
  if (filteredDexterity === "right") {
    enriched = enriched.filter(item => !item.metrics.isLefty);
  } else if (filteredDexterity === "left") {
    enriched = enriched.filter(item => item.metrics.isLefty);
  }
  // "all" keeps both

  // 4. Sort
  enriched.sort((a, b) => {
    if (sortMode === "true_cost_asc") return a.metrics.trueLandedCost - b.metrics.trueLandedCost;
    if (sortMode === "price_asc") return a.price - b.price;
    if (sortMode === "distance_asc") return a.metrics.driveHours - b.metrics.driveHours;
    if (sortMode === "days_desc") return (b.days_on_market || 0) - (a.days_on_market || 0);
    if (sortMode === "days_asc") return (a.days_on_market ?? 9999) - (b.days_on_market ?? 9999);
    if (sortMode === "weight_asc") return (a.weight_lbs ?? 99) - (b.weight_lbs ?? 99);
    if (sortMode === "year_desc") return (b.year || 0) - (a.year || 0);
    if (sortMode === "grade") {
      const order = { "A+": 1, "A": 2, "B+": 3, "B": 4, "C": 5 };
      return (order[a.metrics.grade] || 99) - (order[b.metrics.grade] || 99);
    }
    return 0;
  });

  // Save for Interactive UK Map Modal & refresh Market Pulse bar
  lastRenderedListings = enriched;
  updateMarketPulse(enriched);

  // Update live results counter badge
  const countBadge = document.getElementById("resultsCountBadge");
  if (countBadge) {
    countBadge.textContent = `${enriched.length} of ${rawListings.length} guitars`;
  }

  container.innerHTML = "";

  if (enriched.length === 0) {
    container.className = "grid grid-cols-1 gap-5";
    container.innerHTML = `
      <div class="col-span-full py-16 text-center bg-card border border-border rounded-xl p-8 space-y-2">
        <div class="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-secondary border border-border text-muted-foreground">
          <i data-lucide="search-x" class="w-5 h-5"></i>
        </div>
        <p class="text-sm font-semibold text-foreground">No guitars match the selected filters</p>
        <p class="text-xs text-muted-foreground max-w-md mx-auto">
          Try raising the Max Asking Price slider (currently £${maxPrice.toLocaleString()}), clearing the Shortlist/Search filter, or switching Dexterity to "All".
        </p>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
    return;
  }

  // Compact shadcn Data Table View
  if (viewMode === "table") {
    container.className = "block";
    const rowsHtml = enriched.map(item => {
      const m = item.metrics;
      const isSaved = shortlistedIds.has(item.id);
      const priceDrop = Number(item.price_drop || 0);
      const days = typeof item.days_on_market === "number" ? item.days_on_market : null;
      return `
        <tr class="border-b border-border hover:bg-accent/50 transition-colors">
          <td class="py-2.5 pl-4 pr-2 whitespace-nowrap">
            <span class="inline-flex items-center rounded px-2 py-0.5 text-[10px] font-bold ${m.gradePillClass}">${m.grade}</span>
          </td>
          <td class="py-2.5 px-2 max-w-[280px]">
            <div class="flex items-center gap-2.5">
              <img src="${item.image_url}" alt="" class="w-10 h-10 rounded-md object-cover border border-border shrink-0 bg-background">
              <div class="min-w-0">
                <a href="${item.url}" target="_blank" rel="noopener noreferrer" class="font-semibold text-foreground hover:text-primary transition-colors block truncate" title="${escapeQuotes(item.title)}">${item.title}</a>
                <div class="text-[11px] text-muted-foreground truncate">
                  ${m.is345 ? '<span class="inline-flex items-center rounded px-1.5 py-0.2 text-[10px] font-bold bg-primary/15 text-primary border border-primary/30 mr-1">ES-345</span>' : ''}${m.isSatin ? '<span class="inline-flex items-center rounded px-1.5 py-0.2 text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35 mr-1" title="Satin finish (entry tier vs Standard Gloss)">SATIN</span>' : ''}${item.brand_tier} • ${item.source}${item.weight_display ? ` • <span class="${Number(item.weight_lbs) < 8 ? 'text-emerald-400 font-medium' : ''}">${item.weight_display}</span>` : ''}
                </div>
              </div>
            </div>
          </td>
          <td class="py-2.5 px-2 whitespace-nowrap text-muted-foreground tabular-nums">
            <div>${m.hasKnownLocation ? item.postcode : 'UK (TBC)'}</div>
            <div class="text-[10px]">${m.hasKnownLocation ? `${m.oneWayMiles} mi (${m.driveHours}h)` : 'Location TBC'}</div>
          </td>
          <td class="py-2.5 px-2 whitespace-nowrap tabular-nums">
            <div class="font-semibold text-foreground">£${item.price.toLocaleString()}${item.is_auction ? `<span class="inline-flex items-center rounded px-1.5 py-0.2 text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 ml-1">AUCTION</span>` : ''}</div>
            ${Number(item.direct_savings || 0) >= 25 ? `<div class="text-[10px] font-semibold text-emerald-400" title="${escapeQuotes((item.also_on || []).map(a => `${a.platform}: £${Number(a.price).toLocaleString()}`).join(' • '))}">Save £${Math.round(Number(item.direct_savings)).toLocaleString()} direct</div>` : ''}
            ${item.fake_risk ? `
              <span class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold bg-cherry text-white shadow-sm" title="${escapeQuotes(item.fake_reason || 'Counterfeit red flag detected')}">
                <i data-lucide="alert-triangle" class="w-3 h-3"></i>
                <span>FAKE RISK</span>
              </span>
            ` : ''}
            ${priceDrop > 0 ? `<div class="text-[10px] font-semibold text-emerald-400">↓ −£${Math.round(priceDrop)}</div>` : ''}
          </td>
          <td class="py-2.5 px-2 whitespace-nowrap tabular-nums">
            <div class="${m.cheaperMethod === 'ship' ? 'text-emerald-400 font-medium' : 'text-primary font-medium'}">${m.cheaperMethodLabel}</div>
            <div class="text-[10px] text-muted-foreground">${m.cheaperMethod === 'ship' ? (m.shippingCost === 0 ? 'Free Delivery' : '+£' + m.shippingCost.toFixed(0) + ' post') : '+£' + m.fuelCost + ' petrol'}</div>
          </td>
          <td class="py-2.5 px-2 whitespace-nowrap font-bold text-primary text-sm tabular-nums">
            £${m.trueLandedCost.toLocaleString()}
          </td>
          <td class="py-2.5 px-2 whitespace-nowrap text-muted-foreground tabular-nums">
            ${days !== null ? (days >= 30 ? `<span class="text-primary font-semibold">${days}d</span>` : `${days}d`) : '—'}
          </td>
          <td class="py-2.5 pl-2 pr-4 whitespace-nowrap text-right">
            <div class="inline-flex items-center gap-1">
              <button onclick="toggleShortlist('${escapeQuotes(item.id)}')" class="h-7 w-7 inline-flex items-center justify-center rounded-md border border-border ${isSaved ? 'bg-cherry/20 text-cherry border-cherry/40' : 'bg-secondary text-muted-foreground hover:text-foreground'}" title="${isSaved ? 'Remove from Shortlist' : 'Save to Shortlist'}">
                <i data-lucide="heart" class="w-3.5 h-3.5 ${isSaved ? 'fill-current' : ''}"></i>
              </button>
              <button onclick="hideListing('${escapeQuotes(item.id)}')" class="h-7 w-7 inline-flex items-center justify-center rounded-md border border-border bg-secondary text-muted-foreground hover:text-foreground" title="Hide listing">
                <i data-lucide="eye-off" class="w-3.5 h-3.5"></i>
              </button>
              <a href="${item.url}" target="_blank" rel="noopener noreferrer" class="h-7 px-2.5 inline-flex items-center gap-1 rounded-md bg-primary text-primary-foreground text-[11px] font-semibold hover:bg-primary/90">
                <span>View</span>
                <i data-lucide="external-link" class="w-3 h-3"></i>
              </a>
            </div>
          </td>
        </tr>
      `;
    }).join("");

    container.innerHTML = `
      <div class="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
        <div class="overflow-x-auto custom-scrollbar">
          <table class="w-full text-left text-xs">
            <thead class="border-b border-border bg-secondary/70 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
              <tr>
                <th class="py-3 pl-4 pr-2">Grade</th>
                <th class="py-3 px-2">Guitar &amp; Source</th>
                <th class="py-3 px-2">Location</th>
                <th class="py-3 px-2">Asking</th>
                <th class="py-3 px-2">Best Route</th>
                <th class="py-3 px-2">Landed</th>
                <th class="py-3 px-2">Age</th>
                <th class="py-3 pl-2 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
    return;
  }

  // Card Grid View
  container.className = "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5";

  enriched.forEach(item => {
    const m = item.metrics;
    const card = document.createElement("article");
    card.className = "group rounded-xl border border-border bg-card text-card-foreground shadow-sm hover:border-[#42352C] transition-all flex flex-col justify-between overflow-hidden";

    // Clean era label (strip leading emojis for crisp shadcn badge look)
    const cleanEra = (item.era_badge || "ERA UNKNOWN").replace(/^[^\w\d]+/u, "").trim() || item.era_badge;
    const daysOnMarket = typeof item.days_on_market === "number" ? item.days_on_market : null;
    const priceDrop = Number(item.price_drop || 0);
    const isNewToday = Boolean(item.is_new_today);

    const marketBadgeHtml = daysOnMarket !== null
      ? (daysOnMarket >= 30
          ? `<span class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-primary/15 text-primary border border-primary/30 tabular-nums" title="Listed ${daysOnMarket} days ago — strong negotiation leverage"><i data-lucide="clock" class="w-2.5 h-2.5"></i>${daysOnMarket}d • Negotiate</span>`
          : (isNewToday
              ? `<span class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">NEW</span>`
              : `<span class="inline-flex items-center gap-1 text-[10px] text-muted-foreground/80 tabular-nums"><i data-lucide="clock" class="w-2.5 h-2.5"></i>${daysOnMarket}d</span>`))
      : "";

    // Build clean primary highlight pill (max 1 on image overlay to avoid badge clutter)
    const directSavings = Number(item.direct_savings || 0);
    let highlightPillHtml = "";
    if (item.fake_risk) {
      highlightPillHtml = `
        <span class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold bg-cherry text-white shadow-sm" title="${escapeQuotes(item.fake_reason || 'Counterfeit red flag detected')}">
          <i data-lucide="alert-triangle" class="w-3 h-3"></i>
          <span>FAKE RISK</span>
        </span>`;
    } else if (directSavings >= 25) {
      highlightPillHtml = `
        <span class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold bg-emerald-500/95 text-background shadow-sm tabular-nums" title="${escapeQuotes('Cheaper direct than ' + (item.also_on || []).map(a => `${a.platform} (£${Number(a.price).toLocaleString()})`).join(', '))}">
          <i data-lucide="badge-pound-sterling" class="w-3 h-3"></i>
          <span>SAVE £${Math.round(directSavings).toLocaleString()} DIRECT</span>
        </span>`;
    } else if (priceDrop > 0) {
      highlightPillHtml = `
        <span class="inline-flex items-center gap-0.5 rounded-md px-2 py-0.5 text-[10px] font-bold bg-emerald-500 text-background shadow-sm tabular-nums">
          <i data-lucide="trending-down" class="w-3 h-3"></i>
          <span>−£${Math.round(priceDrop).toLocaleString()}</span>
        </span>`;
    }

    // Build compact metadata spec strip (shown quietly below title — zero image clutter)
    const specParts = [];
    if (m.is345) {
      specParts.push(`<span class="font-semibold text-primary">ES-345</span>`);
    }
    if (m.isSatin) {
      specParts.push(`<span class="inline-flex items-center rounded px-1.5 py-0.2 text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35" title="Satin finish (entry-level vs Standard Gloss — graded with £1,600 A+ steal threshold)">SATIN FINISH</span>`);
    }
    if (item.weight_display && typeof item.weight_lbs === "number") {
      const kg = (item.weight_lbs / 2.20462).toFixed(2);
      const isFeather = item.weight_lbs < 8.0;
      specParts.push(`<span class="inline-flex items-center gap-1 tabular-nums ${isFeather ? 'text-emerald-400 font-medium' : 'text-muted-foreground'}" title="${kg} kg${isFeather ? ' • Lightweight (< 8 lbs)' : ''}"><i data-lucide="scale" class="w-3 h-3"></i>${item.weight_display}</span>`);
    }
    if (m.isLefty) {
      specParts.push(`<span class="font-semibold text-purple-300">Left-Handed</span>`);
    }
    if (guitarNotes[item.id] && guitarNotes[item.id].trim()) {
      specParts.push(`<span class="inline-flex items-center gap-1 text-primary/90" title="${escapeQuotes(guitarNotes[item.id].trim())}"><i data-lucide="sticky-note" class="w-3 h-3"></i>Note</span>`);
    }
    const specStripHtml = specParts.length > 0
      ? `<div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground pt-0.5">${specParts.join('<span class="text-border">•</span>')}</div>`
      : "";

    card.innerHTML = `
      <div>
        <!-- Image & Overlay Badges -->
        <div class="relative aspect-[16/10] w-full bg-background overflow-hidden border-b border-border">
          <img src="${item.image_url}" alt="${escapeQuotes(item.title)}" class="w-full h-full object-cover object-center group-hover:scale-[1.02] transition-transform duration-300">
          <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-background/85 via-transparent to-background/30"></div>

          <!-- Top Left Badges: Deal Grade + max 1 highlight pill (+ Auction if applicable) -->
          <div class="absolute top-3 left-3 flex flex-wrap gap-1.5 items-center max-w-[68%]">
            <span class="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] tracking-tight backdrop-blur-md ${m.gradePillClass}">
              ${m.verdict}
            </span>
            ${highlightPillHtml}
            ${item.is_auction ? `
              <span class="inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 backdrop-blur-md">
                AUCTION
              </span>
            ` : ''}
          </div>

          <!-- Top Right Badge: Era -->
          <div class="absolute top-3 right-3">
            <span class="inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-medium bg-background/85 backdrop-blur-md text-primary border border-border">
              ${cleanEra}
            </span>
          </div>

          <!-- Bottom Location Pill -->
          <div class="absolute bottom-2.5 left-3 inline-flex items-center gap-1.5 rounded-md bg-background/85 backdrop-blur-md border border-border px-2 py-0.5 text-[11px] font-medium text-foreground/90 tabular-nums">
            <i data-lucide="map-pin" class="w-3 h-3 text-primary"></i>
            <span>${m.hasKnownLocation ? `${item.postcode} • ${m.oneWayMiles} mi (${m.driveHours}h from ${currentHub})` : 'UK • Location TBC'}</span>
          </div>

          <!-- Bottom Right: Shortlist & Remove from Feed Quick Actions -->
          <div class="absolute bottom-2.5 right-3 flex items-center gap-1.5">
            <button
              onclick="toggleShortlist('${escapeQuotes(item.id)}')"
              class="h-7 w-7 inline-flex items-center justify-center rounded-md backdrop-blur-md border transition-colors ${shortlistedIds.has(item.id) ? 'bg-cherry text-white border-cherry shadow-sm' : 'bg-background/85 text-muted-foreground hover:text-foreground border-border'}"
              title="${shortlistedIds.has(item.id) ? 'Remove from Shortlist' : 'Save to Shortlist'}">
              <i data-lucide="heart" class="w-3.5 h-3.5 ${shortlistedIds.has(item.id) ? 'fill-current' : ''}"></i>
            </button>
            <button
              onclick="hideListing('${escapeQuotes(item.id)}')"
              class="h-7 w-7 inline-flex items-center justify-center rounded-md bg-background/85 backdrop-blur-md border border-border text-muted-foreground hover:text-cherry hover:border-cherry/50 transition-colors"
              title="Remove from feed">
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>

        <!-- Card Content -->
        <div class="p-4 space-y-3.5">
          <div class="space-y-1">
            <div class="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
              <span class="truncate">${item.brand_tier} • ${item.source}</span>
              <div class="flex items-center gap-1.5 shrink-0">
                ${marketBadgeHtml}
              </div>
            </div>
            <h3 class="text-sm font-semibold text-foreground leading-snug line-clamp-2" title="${escapeQuotes(item.title)}">
              ${item.title}
            </h3>
            ${specStripHtml}
          </div>

          <!-- Price & Route Comparison Panel -->
          <div class="rounded-lg border border-border bg-background/70 p-3 space-y-2.5 text-xs">
            <div class="flex justify-between items-baseline">
              <span class="text-muted-foreground">${item.is_auction ? 'Current Bid (Auction)' : 'Asking Price'}</span>
              <div class="flex items-baseline gap-2 tabular-nums">
                ${priceDrop > 0 && item.initial_price ? `<span class="text-[11px] text-muted-foreground line-through">£${Number(item.initial_price).toLocaleString()}</span>` : ''}
                <span class="text-foreground font-semibold text-sm">£${item.price.toLocaleString()}</span>
              </div>
            </div>
            ${renderPriceHistoryHtml(item)}

            <!-- Route Comparison Split -->
            <div class="grid grid-cols-2 gap-2 pt-2 border-t border-border text-[11px]">
              <!-- Road Trip Option -->
              <div class="p-2.5 rounded-md border ${m.cheaperMethod === 'drive' ? 'bg-primary/10 border-primary/40' : 'bg-card/80 border-border'}">
                <div class="flex items-center justify-between gap-1 font-semibold ${m.cheaperMethod === 'drive' ? 'text-primary' : 'text-muted-foreground'}">
                  <span class="inline-flex items-center gap-1"><i data-lucide="car" class="w-3 h-3"></i> Road Trip</span>
                  ${m.cheaperMethod === 'drive' ? '<span class="rounded bg-primary text-primary-foreground text-[9px] font-bold px-1.5 py-0.2">BEST</span>' : ''}
                </div>
                <div class="text-muted-foreground mt-1.5 tabular-nums">Petrol: <strong class="text-foreground">${m.hasKnownLocation ? '+£' + m.fuelCost : 'TBC'}</strong></div>
                <div class="text-[10px] text-muted-foreground/80 tabular-nums">${m.hasKnownLocation ? `${m.roundTripMiles} mi round` : 'Ask seller postcode'}</div>
                <div class="text-foreground font-semibold mt-1 tabular-nums">${m.hasKnownLocation ? '£' + m.landedDriveCost.toLocaleString() : 'TBC'}</div>
              </div>

              <!-- Seller Delivery Option -->
              <div class="p-2.5 rounded-md border ${m.cheaperMethod === 'ship' ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-card/80 border-border'}">
                <div class="flex items-center justify-between gap-1 font-semibold ${m.cheaperMethod === 'ship' ? 'text-emerald-400' : 'text-muted-foreground'}">
                  <span class="inline-flex items-center gap-1"><i data-lucide="package" class="w-3 h-3"></i> Delivery</span>
                  ${m.cheaperMethod === 'ship' ? '<span class="rounded bg-emerald-500 text-background text-[9px] font-bold px-1.5 py-0.2">BEST</span>' : ''}
                </div>
                <div class="text-muted-foreground mt-1.5 tabular-nums">Fee: <strong class="${m.shippingCost === 0 && m.shippingAvailable ? 'text-emerald-400' : 'text-foreground'}">${m.shippingAvailable ? (m.shippingCost === 0 ? 'FREE' : '+£' + m.shippingCost.toFixed(2)) : 'N/A'}</strong></div>
                <div class="text-[10px] text-muted-foreground/80 truncate" title="${escapeQuotes(m.shippingCarrier)}">${m.shippingCarrier}</div>
                <div class="text-foreground font-semibold mt-1 tabular-nums">${m.shippingAvailable ? '£' + m.landedShipCost.toLocaleString() : 'Collection only'}</div>
              </div>
            </div>

            <!-- Cheaper Route Callout -->
            <div class="px-2.5 py-1.5 rounded-md text-[11px] font-medium flex items-center gap-1.5 ${m.cheaperCalloutClass}">
              <i data-lucide="${m.cheaperIcon}" class="w-3.5 h-3.5 shrink-0"></i>
              <span class="leading-tight">${m.cheaperText}</span>
            </div>

            ${item.has_case ? '' : `
            <div class="flex justify-between items-baseline text-[11px] text-cherry font-medium">
              <span>Missing Hard Case Penalty</span>
              <span class="tabular-nums">+£150</span>
            </div>
            `}

            <!-- Final Best Landed Cost -->
            <div class="border-t border-border pt-2.5 flex justify-between items-baseline">
              <div>
                <span class="font-medium text-foreground">True Landed Cost</span>
                <span class="text-[10px] text-muted-foreground block">via ${m.cheaperMethodLabel}</span>
              </div>
              <span class="text-lg font-bold tracking-tight text-primary tabular-nums">£${m.trueLandedCost.toLocaleString()}</span>
            </div>

            ${Array.isArray(item.also_on) && item.also_on.length > 0 ? `
            <div class="border-t border-border/70 pt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
              <span class="font-medium text-emerald-400">Also listed on:</span>
              ${item.also_on.map(alt => `<a href="${alt.url}" target="_blank" rel="noopener noreferrer" class="underline decoration-border hover:text-foreground hover:decoration-primary tabular-nums">${alt.platform} (£${Number(alt.price).toLocaleString()})</a>`).join('<span>•</span>')}
            </div>
            ` : ''}
          </div>

          ${item.fake_risk && item.fake_reason ? `
          <div class="rounded-md border border-cherry/40 bg-cherry/10 px-2.5 py-2 text-[11px] text-cherry font-medium flex items-start gap-1.5">
            <i data-lucide="alert-triangle" class="w-3.5 h-3.5 shrink-0 mt-0.5"></i>
            <span>${item.fake_reason}</span>
          </div>
          ` : ''}

          <!-- Valuation Notes -->
          <p class="text-[11px] text-muted-foreground leading-relaxed">
            ${m.notes}
          </p>
        </div>
      </div>

      <!-- Card Footer Actions -->
      <div class="p-4 pt-0 space-y-2">
        <div class="grid ${m.shippingAvailable ? 'grid-cols-2' : 'grid-cols-1'} gap-2">
          <button
            onclick="generateRoadTripOffer('${escapeQuotes(item.title)}', ${item.price}, ${m.suggestedDriveOffer}, ${m.roundTripMiles}, '${currentHub}', ${m.fuelCost})"
            class="h-8 px-2.5 inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-secondary/70 hover:bg-accent hover:border-primary/40 text-foreground text-[11px] font-medium transition-colors tabular-nums"
            title="Copy Road Trip discount offer message to clipboard">
            <i data-lucide="car" class="w-3 h-3 text-primary"></i>
            <span>Offer £${m.suggestedDriveOffer}</span>
          </button>

          ${m.shippingAvailable ? `
          <button
            onclick="generateShippedOffer('${escapeQuotes(item.title)}', ${item.price}, ${m.suggestedShipOffer}, '${escapeQuotes(m.shippingCarrier)}')"
            class="h-8 px-2.5 inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-secondary/70 hover:bg-accent hover:border-emerald-500/40 text-foreground text-[11px] font-medium transition-colors tabular-nums"
            title="Copy Seller Delivery discount offer message to clipboard">
            <i data-lucide="package" class="w-3 h-3 text-emerald-400"></i>
            <span>Ship £${m.suggestedShipOffer}</span>
          </button>
          ` : ''}
        </div>

        <a
          href="${item.url}"
          target="_blank"
          rel="noopener noreferrer"
          class="w-full h-9 inline-flex items-center justify-center gap-1.5 rounded-md bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs transition-colors shadow-sm">
          <span class="truncate max-w-[85%]">View on ${item.source}</span>
          <i data-lucide="external-link" class="w-3.5 h-3.5 shrink-0"></i>
        </a>
      </div>
    `;

    container.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

// Interactive Dark-Mode UK Deal Map (Leaflet)
function renderUkMap() {
  const mapEl = document.getElementById("ukMapContainer");
  if (!mapEl || typeof L === "undefined") return;

  if (!ukMapInstance) {
    ukMapInstance = L.map("ukMapContainer", { zoomControl: true }).setView([53.0, -1.5], 6);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=cb1_5ed0_1_b95608f1df538185247b2f9e", {
      attribution: "&copy; OpenStreetMap &copy; CARTO",
      subdomains: "abcd",
      maxZoom: 18
    }).addTo(ukMapInstance);
    ukMapLayerGroup = L.layerGroup().addTo(ukMapInstance);
  }

  ukMapLayerGroup.clearLayers();

  const maxDriveHours = parseFloat(document.getElementById("driveSlider")?.value || "3");
  const radiusMeters = ((maxDriveHours * 50) / 1.25) * 1609.34;

  // Plot Hull & Somerset Hubs + Active Hub Radius Circle
  Object.entries(HUBS).forEach(([key, h]) => {
    const isActive = (key === currentHub);
    if (isActive) {
      L.circle([h.lat, h.lng], {
        radius: radiusMeters,
        color: "#E59A28",
        weight: 1.5,
        dashArray: "6 6",
        fillColor: "#E59A28",
        fillOpacity: 0.06
      }).addTo(ukMapLayerGroup);
    }
    L.circleMarker([h.lat, h.lng], {
      radius: isActive ? 8 : 6,
      color: "#FFFFFF",
      weight: 2,
      fillColor: isActive ? "#3B82F6" : "#64748B",
      fillOpacity: 1
    }).bindPopup(`<div class="text-xs"><strong class="text-primary">${h.name} (${h.postcode})</strong><br><span class="text-muted-foreground">${isActive ? 'Active Home Hub • ' + maxDriveHours + 'h drive ring' : 'Secondary Hub'}</span></div>`).addTo(ukMapLayerGroup);
  });

  // Plot every filtered guitar with subtle deterministic jitter for overlapping postcodes
  const coordCounts = {};
  let plotted = 0;
  lastRenderedListings.forEach(item => {
    if (!item.coords || item.coords.length !== 2) return;
    const m = item.metrics;
    const cKey = `${item.coords[0].toFixed(3)},${item.coords[1].toFixed(3)}`;
    const idx = coordCounts[cKey] || 0;
    coordCounts[cKey] = idx + 1;

    const angle = idx * 2.39996; // golden angle spread
    const spread = idx === 0 ? 0 : Math.min(0.06, 0.012 * Math.sqrt(idx));
    const lat = item.coords[0] + Math.sin(angle) * spread;
    const lng = item.coords[1] + Math.cos(angle) * spread * 1.4;

    let color = "#A69A8E";
    let radius = 6;
    if (m.grade === "A+") { color = "#10B981"; radius = 8; }
    else if (m.grade === "A") { color = "#E59A28"; radius = 7; }
    else if (m.grade === "C") { color = "#57534E"; radius = 5; }

    const popupHtml = `
      <div style="width:230px;font-family:Inter,sans-serif;">
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">
          <img src="${item.image_url}" style="width:48px;height:48px;object-fit:cover;border-radius:6px;border:1px solid #2A221D;">
          <div style="min-width:0;">
            <div style="font-size:10px;font-weight:700;color:${color};">${m.verdict}</div>
            <div style="font-size:12px;font-weight:600;color:#F5EFE6;line-height:1.25;margin-top:2px;">${item.title}</div>
          </div>
        </div>
        <div style="font-size:11px;color:#A69A8E;line-height:1.45;margin-bottom:8px;">
          <div>${item.source} • <strong>${item.postcode}</strong> (${m.driveHours}h)</div>
          <div>Ask: <strong style="color:#F5EFE6;">£${item.price.toLocaleString()}</strong> • Landed: <strong style="color:#E59A28;">£${m.trueLandedCost.toLocaleString()}</strong></div>
          <div>Best: ${m.cheaperMethodLabel}</div>
        </div>
        <a href="${item.url}" target="_blank" rel="noopener noreferrer" style="display:block;text-align:center;background:#E59A28;color:#0B0908;font-weight:700;font-size:11px;padding:6px 10px;border-radius:6px;text-decoration:none;">
          View Live Listing &rarr;
        </a>
      </div>
    `;

    L.circleMarker([lat, lng], {
      radius,
      color: "#0B0908",
      weight: 1.5,
      fillColor: color,
      fillOpacity: 0.92
    }).bindPopup(popupHtml).addTo(ukMapLayerGroup);
    plotted++;
  });

  const sub = document.getElementById("mapSubtitle");
  if (sub) {
    sub.textContent = `Plotting ${plotted} filtered guitars • ${currentHub} ${maxDriveHours}h drive-time radius ring`;
  }
  setTimeout(() => ukMapInstance.invalidateSize(), 120);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function removeFromCompare(id) {
  shortlistedIds.delete(id);
  saveUserSets();
  renderListings();
  renderCompareModal();
  showToast("Removed from Shortlist");
}

function onCompareNoteInput(id, el) {
  saveGuitarNote(id, el.value);
  const statusEl = el.parentElement?.querySelector(".note-saved-indicator");
  if (statusEl) {
    statusEl.textContent = el.value.trim() ? "Saved" : "";
  }
}

// Side-by-Side Shortlist Comparison Modal
function renderCompareModal() {
  const body = document.getElementById("compareBody");
  const sub = document.getElementById("compareSubtitle");
  if (!body) return;

  const mpg = parseFloat(document.getElementById("mpgSlider")?.value || "38");
  const fuelPrice = parseFloat(document.getElementById("fuelSlider")?.value || "1.42");
  const maxDriveHours = parseFloat(document.getElementById("driveSlider")?.value || "3");

  const items = rawListings
    .filter(item => shortlistedIds.has(item.id) && !hiddenIds.has(item.id))
    .map(item => ({ ...item, metrics: computeListingMetrics(item, mpg, fuelPrice, maxDriveHours) }))
    .sort((a, b) => a.metrics.trueLandedCost - b.metrics.trueLandedCost);

  if (sub) {
    sub.textContent = items.length > 0
      ? `Comparing ${items.length} shortlisted guitar${items.length === 1 ? "" : "s"} from ${currentHub} HQ • Notes auto-save locally`
      : "Heart guitars in the feed to compare them side-by-side";
  }

  if (items.length === 0) {
    body.innerHTML = `
      <div class="py-16 text-center space-y-2">
        <div class="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-secondary border border-border text-muted-foreground">
          <i data-lucide="heart" class="w-5 h-5"></i>
        </div>
        <p class="text-sm font-semibold text-foreground">Your Shortlist is empty</p>
        <p class="text-xs text-muted-foreground max-w-sm mx-auto">
          Click the heart icon on any 2–4 guitars in the feed, then click Compare to evaluate landed cost, drive vs delivery, weight, and your seller notes side-by-side.
        </p>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
    return;
  }

  const minLanded = Math.min(...items.map(i => i.metrics.trueLandedCost));
  const weightedItems = items.filter(i => typeof i.weight_lbs === "number");
  const minWeight = weightedItems.length >= 2 ? Math.min(...weightedItems.map(i => i.weight_lbs)) : null;

  const headerCells = items.map(item => `
    <th class="p-3 align-top min-w-[230px] max-w-[270px] border-l border-border bg-card/80">
      <div class="relative rounded-lg overflow-hidden border border-border mb-2.5 aspect-[16/10] bg-background">
        <img src="${item.image_url}" alt="${escapeQuotes(item.title)}" class="w-full h-full object-cover">
        <button onclick="removeFromCompare('${escapeQuotes(item.id)}')" class="absolute top-2 right-2 h-6 w-6 inline-flex items-center justify-center rounded-md bg-background/85 backdrop-blur-md border border-border text-muted-foreground hover:text-cherry transition-colors" title="Remove from Shortlist">
          <i data-lucide="x" class="w-3.5 h-3.5"></i>
        </button>
      </div>
      <a href="${item.url}" target="_blank" rel="noopener noreferrer" class="text-xs font-semibold text-foreground hover:text-primary leading-snug line-clamp-2 block transition-colors" title="${escapeQuotes(item.title)}">${escapeHtml(item.title)}</a>
      <div class="text-[11px] text-muted-foreground mt-1 truncate">${escapeHtml(item.brand_tier)} • ${escapeHtml(item.source)}</div>
    </th>
  `).join("");

  const row = (label, cellsHtml) => `
    <tr class="border-t border-border">
      <th class="sticky left-0 z-10 bg-secondary/95 backdrop-blur-sm px-3.5 py-2.5 text-left text-[11px] font-semibold text-muted-foreground whitespace-nowrap align-top w-36">${label}</th>
      ${cellsHtml}
    </tr>
  `;

  const gradeCells = items.map(item => `
    <td class="p-3 border-l border-border align-top">
      <span class="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] ${item.metrics.gradePillClass}">${escapeHtml(item.metrics.verdict)}</span>
    </td>
  `).join("");

  const landedCells = items.map(item => {
    const m = item.metrics;
    const isBest = items.length > 1 && m.trueLandedCost === minLanded;
    return `
      <td class="p-3 border-l border-border align-top tabular-nums ${isBest ? 'bg-emerald-500/5' : ''}">
        <div class="flex items-center gap-2">
          <span class="text-base font-bold ${isBest ? 'text-emerald-400' : 'text-primary'}">£${m.trueLandedCost.toLocaleString()}</span>
          ${isBest ? '<span class="rounded bg-emerald-500/20 border border-emerald-500/40 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">BEST VALUE</span>' : ''}
        </div>
        <div class="text-[11px] text-muted-foreground mt-0.5">via ${escapeHtml(m.cheaperMethodLabel)}</div>
      </td>
    `;
  }).join("");

  const askingCells = items.map(item => {
    const drop = Number(item.price_drop || 0);
    const directSav = Number(item.direct_savings || 0);
    return `
      <td class="p-3 border-l border-border align-top tabular-nums">
        <div class="text-xs font-semibold text-foreground">
          £${item.price.toLocaleString()}
          ${drop > 0 && item.initial_price ? `<span class="text-[11px] text-muted-foreground line-through ml-1">£${Number(item.initial_price).toLocaleString()}</span>` : ''}
        </div>
        ${directSav >= 25 ? `<div class="text-[10px] font-semibold text-emerald-400 mt-0.5">Save £${Math.round(directSav)} direct</div>` : ''}
        ${drop > 0 ? `<div class="text-[10px] font-semibold text-emerald-400 mt-0.5">↓ −£${Math.round(drop)} drop</div>` : ''}
        ${renderPriceHistoryHtml(item)}
      </td>
    `;
  }).join("");

  const routeCells = items.map(item => {
    const m = item.metrics;
    return `
      <td class="p-3 border-l border-border align-top text-[11px] space-y-1 tabular-nums">
        <div class="${m.cheaperMethod === 'drive' ? 'text-primary font-semibold' : 'text-muted-foreground'}">
          Drive: ${m.hasKnownLocation ? `${m.oneWayMiles} mi (${m.driveHours}h) • +£${m.fuelCost}` : 'Location TBC'}
        </div>
        <div class="${m.cheaperMethod === 'ship' ? 'text-emerald-400 font-semibold' : 'text-muted-foreground'}">
          Delivery: ${m.shippingAvailable ? (m.shippingCost === 0 ? 'FREE' : '+£' + m.shippingCost.toFixed(0)) : 'Collection Only'}
        </div>
        <div class="text-[10px] text-muted-foreground/80">${m.hasKnownLocation ? escapeHtml(item.postcode) : 'UK (TBC)'}</div>
      </td>
    `;
  }).join("");

  const eraCells = items.map(item => {
    const cleanEra = (item.era_badge || "ERA UNKNOWN").replace(/^[^\w\d]+/u, "").trim() || item.era_badge;
    return `
      <td class="p-3 border-l border-border align-top text-[11px]">
        <div class="font-semibold text-primary">${escapeHtml(cleanEra)}</div>
        <div class="text-muted-foreground mt-0.5 leading-snug">${escapeHtml(item.era_notes || (item.year ? `Year ${item.year}` : 'Spec not stated'))}</div>
      </td>
    `;
  }).join("");

  const weightCells = items.map(item => {
    const hasW = typeof item.weight_lbs === "number" && item.weight_display;
    const isLightest = hasW && minWeight !== null && item.weight_lbs === minWeight;
    const kg = hasW ? (item.weight_lbs / 2.20462).toFixed(2) : null;
    return `
      <td class="p-3 border-l border-border align-top text-[11px] tabular-nums">
        ${hasW ? `
          <div class="flex items-center gap-1.5">
            <span class="font-semibold ${item.weight_lbs < 8.0 ? 'text-emerald-400' : 'text-foreground'}">${escapeHtml(item.weight_display)}</span>
            ${isLightest ? '<span class="rounded bg-emerald-500/20 border border-emerald-500/40 px-1.5 py-0.2 text-[9px] font-bold text-emerald-300">LIGHTEST</span>' : ''}
          </div>
          <div class="text-[10px] text-muted-foreground">${kg} kg</div>
        ` : '<span class="text-muted-foreground/70">Not listed</span>'}
      </td>
    `;
  }).join("");

  const conditionCells = items.map(item => `
    <td class="p-3 border-l border-border align-top text-[11px] space-y-1">
      <div class="${item.has_case ? 'text-emerald-400' : 'text-cherry font-semibold'}">
        ${item.has_case ? 'Hard Case Included' : 'No Hard Case (+£150)'}
      </div>
      ${item.has_repair ? '<div class="text-amber-300 font-semibold">Headstock / Neck Repair</div>' : '<div class="text-muted-foreground">No repairs noted</div>'}
      ${item.metrics.isSatin ? '<div class="text-amber-300 font-semibold">Satin Finish (Entry Tier)</div>' : '<div class="text-muted-foreground">Gloss Finish</div>'}
      ${item.metrics.is345 ? '<div class="text-primary font-semibold">ES-345 Spec</div>' : ''}
    </td>
  `).join("");

  const ageCells = items.map(item => {
    const days = typeof item.days_on_market === "number" ? item.days_on_market : null;
    return `
      <td class="p-3 border-l border-border align-top text-[11px] tabular-nums">
        ${days !== null ? (days >= 30
          ? `<span class="text-primary font-semibold">${days} days</span><div class="text-[10px] text-muted-foreground">Strong offer leverage</div>`
          : `<span class="text-foreground font-medium">${days === 0 ? 'New today' : days + ' days'}</span>`) : '<span class="text-muted-foreground">—</span>'}
      </td>
    `;
  }).join("");

  const offerCells = items.map(item => {
    const m = item.metrics;
    return `
      <td class="p-3 border-l border-border align-top space-y-1.5">
        <div class="flex flex-wrap gap-1.5">
          <button onclick="generateRoadTripOffer('${escapeQuotes(item.title)}', ${item.price}, ${m.suggestedDriveOffer}, ${m.roundTripMiles}, '${currentHub}', ${m.fuelCost})" class="h-7 px-2 inline-flex items-center gap-1 rounded border border-border bg-secondary hover:bg-accent text-[11px] font-medium text-foreground tabular-nums">
            <i data-lucide="car" class="w-3 h-3 text-primary"></i>
            <span>£${m.suggestedDriveOffer}</span>
          </button>
          ${m.shippingAvailable ? `
            <button onclick="generateShippedOffer('${escapeQuotes(item.title)}', ${item.price}, ${m.suggestedShipOffer}, '${escapeQuotes(m.shippingCarrier)}')" class="h-7 px-2 inline-flex items-center gap-1 rounded border border-border bg-secondary hover:bg-accent text-[11px] font-medium text-foreground tabular-nums">
              <i data-lucide="package" class="w-3 h-3 text-emerald-400"></i>
              <span>£${m.suggestedShipOffer}</span>
            </button>
          ` : ''}
        </div>
        <a href="${item.url}" target="_blank" rel="noopener noreferrer" class="w-full h-7 inline-flex items-center justify-center gap-1 rounded bg-primary hover:bg-primary/90 text-primary-foreground text-[11px] font-semibold transition-colors">
          <span>Open Listing</span>
          <i data-lucide="external-link" class="w-3 h-3"></i>
        </a>
      </td>
    `;
  }).join("");

  const noteCells = items.map(item => {
    const existing = guitarNotes[item.id] || "";
    return `
      <td class="p-3 border-l border-border align-top">
        <textarea
          rows="3"
          placeholder="Add seller notes (e.g. cash offer, fret wear, COA)..."
          oninput="onCompareNoteInput('${escapeQuotes(item.id)}', this)"
          class="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-[11px] text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-y"
        >${escapeHtml(existing)}</textarea>
        <div class="note-saved-indicator text-[10px] text-emerald-400/90 mt-0.5 h-3.5">${existing.trim() ? 'Saved' : ''}</div>
      </td>
    `;
  }).join("");

  body.innerHTML = `
    <div class="rounded-lg border border-border overflow-x-auto custom-scrollbar bg-card">
      <table class="w-full text-left border-collapse">
        <thead>
          <tr>
            <th class="sticky left-0 z-10 bg-secondary px-3.5 py-3 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider align-bottom w-36">Metric</th>
            ${headerCells}
          </tr>
        </thead>
        <tbody>
          ${row("Deal Grade", gradeCells)}
          ${row("True Landed Cost", landedCells)}
          ${row("Asking Price", askingCells)}
          ${row("Route & Location", routeCells)}
          ${row("Era & Spec", eraCells)}
          ${row("Weight", weightCells)}
          ${row("Case & Condition", conditionCells)}
          ${row("Market Age", ageCells)}
          ${row("Target Offer", offerCells)}
          ${row("Your Notes", noteCells)}
        </tbody>
      </table>
    </div>
  `;

  if (window.lucide) lucide.createIcons();
}

function escapeQuotes(str) {
  return (str || '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

// 1-Click Road Trip Offer Generator with Clipboard Copy
function generateRoadTripOffer(title, askingPrice, suggestedOffer, roundTripMiles, hub, fuelCost) {
  const message = `Hi! I'm very interested in your "${title}". I'm based in ${hub} and would be making the ~${roundTripMiles} mile round-trip drive to collect in person with cash or instant bank transfer. Would you consider £${suggestedOffer} to help offset the petrol cost (£${fuelCost})? I can collect this week/weekend at your convenience. Thanks!`;

  navigator.clipboard.writeText(message).then(() => {
    showToast(`🚗 Copied Road Trip offer of £${suggestedOffer} to clipboard!`);
  }).catch(() => {
    prompt("Copy your Road Trip offer message:", message);
  });
}

// 1-Click Shipped Offer Generator with Clipboard Copy
function generateShippedOffer(title, askingPrice, suggestedOffer, carrier) {
  const message = `Hi! I'm very interested in your "${title}". Would you accept £${suggestedOffer} fully inclusive of insured delivery via ${carrier}? I can send the payment via instant bank transfer/PayPal right away. Thanks!`;

  navigator.clipboard.writeText(message).then(() => {
    showToast(`📦 Copied Shipped offer of £${suggestedOffer} to clipboard!`);
  }).catch(() => {
    prompt("Copy your Shipped delivery offer message:", message);
  });
}

function showToast(text) {
  const toast = document.getElementById("toast");
  const msg = document.getElementById("toastMsg");
  msg.textContent = text;
  toast.classList.remove("translate-y-24", "opacity-0");
  toast.classList.add("translate-y-0", "opacity-100");
  setTimeout(() => {
    toast.classList.add("translate-y-24", "opacity-0");
    toast.classList.remove("translate-y-0", "opacity-100");
  }, 2800);
}

// Fetch deals from server or fallback
async function loadDeals() {
  try {
    // Try scan_meta.json quietly for exact last scan timestamp
    try {
      const mRes = await fetch("scan_meta.json?_t=" + Date.now());
      if (mRes.ok) {
        const mJson = await mRes.json();
        if (mJson && mJson.last_scan_utc) {
          const parsedMeta = new Date(mJson.last_scan_utc);
          if (!isNaN(parsedMeta.getTime())) lastScanTimestamp = parsedMeta;
        }
      }
    } catch {}

    // 1. Try /api/deals with timestamp cache buster
    let res = await fetch("/api/deals?_t=" + Date.now());
    let text = "";
    if (res.ok) {
      text = await res.text();
    }
    // 2. If /api/deals returned HTML or didn't start with '[', fetch static 'deals.json' directly
    if (!text || !text.trim().startsWith("[")) {
      res = await fetch("deals.json?_t=" + Date.now());
      if (res.ok) {
        const lm = res.headers.get("Last-Modified");
        if (lm) {
          const parsedLm = new Date(lm);
          if (!isNaN(parsedLm.getTime()) && (!lastScanTimestamp || parsedLm > lastScanTimestamp)) {
            lastScanTimestamp = parsedLm;
          }
        }
        text = await res.text();
      }
    }

    if (text && text.trim().startsWith("[")) {
      const data = JSON.parse(text);
      if (Array.isArray(data) && data.length > 0) {
        rawListings = mergeLocalImports(data);
        renderListings();
        return;
      }
    }
  } catch (err) {
    console.warn("Could not load dynamic deals.json feed, using fallback:", err);
  }

  // Load fallback seed data
  rawListings = mergeLocalImports(FALLBACK_LISTINGS);
  renderListings();
}

// Setup Event Listeners
document.addEventListener("DOMContentLoaded", () => {
  // Hub Switchers
  const hubHullBtn = document.getElementById("hubHull");
  const hubSomersetBtn = document.getElementById("hubSomerset");
  const activeHubBadge = document.getElementById("activeHubBadge");

  hubHullBtn.addEventListener("click", () => {
    currentHub = "Hull";
    hubHullBtn.className = "hub-btn inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 bg-primary text-primary-foreground font-semibold shadow-sm transition-all";
    hubSomersetBtn.className = "hub-btn inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-muted-foreground hover:text-foreground transition-all";
    activeHubBadge.textContent = "Hub: Hull HQ (HU1)";
    const fbLink = document.getElementById("fbMarketplaceLink");
    const fbSub = document.getElementById("fbMarketplaceSub");
    if (fbLink) fbLink.href = "https://www.facebook.com/marketplace/hull/search?query=gibson%20335";
    if (fbSub) fbSub.textContent = "Hull Radius";
    const gtLink = document.getElementById("gumtreeLink");
    const gtSub = document.getElementById("gumtreeSub");
    if (gtLink) gtLink.href = "https://www.gumtree.com/search?search_category=guitars&search_location=Hull&distance=100&q=gibson+335";
    if (gtSub) gtSub.textContent = "Hull 100mi";
    renderListings();
  });

  hubSomersetBtn.addEventListener("click", () => {
    currentHub = "Somerset";
    hubSomersetBtn.className = "hub-btn inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 bg-primary text-primary-foreground font-semibold shadow-sm transition-all";
    hubHullBtn.className = "hub-btn inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-muted-foreground hover:text-foreground transition-all";
    activeHubBadge.textContent = "Hub: Somerset (TA8)";
    const fbLink = document.getElementById("fbMarketplaceLink");
    const fbSub = document.getElementById("fbMarketplaceSub");
    if (fbLink) fbLink.href = "https://www.facebook.com/marketplace/bristol/search?query=gibson%20335";
    if (fbSub) fbSub.textContent = "Bristol & Somerset";
    const gtLink = document.getElementById("gumtreeLink");
    const gtSub = document.getElementById("gumtreeSub");
    if (gtLink) gtLink.href = "https://www.gumtree.com/search?search_category=guitars&search_location=Bristol&distance=50&q=gibson+335";
    if (gtSub) gtSub.textContent = "Somerset 50mi";
    renderListings();
  });

  // Price Slider
  const priceSlider = document.getElementById("priceSlider");
  const priceVal = document.getElementById("priceVal");
  if (priceSlider && priceVal) {
    priceSlider.addEventListener("input", (e) => {
      const val = parseFloat(e.target.value);
      if (val >= 5000) {
        priceVal.textContent = "£5,000+ (No Limit)";
      } else {
        priceVal.textContent = `£${val.toLocaleString()}`;
      }
      renderListings();
    });
  }

  // Sliders
  const mpgSlider = document.getElementById("mpgSlider");
  const fuelSlider = document.getElementById("fuelSlider");
  const driveSlider = document.getElementById("driveSlider");

  mpgSlider.addEventListener("input", (e) => {
    document.getElementById("mpgVal").textContent = `${e.target.value} MPG`;
    renderListings();
  });

  fuelSlider.addEventListener("input", (e) => {
    document.getElementById("fuelVal").textContent = `£${parseFloat(e.target.value).toFixed(2)} / L`;
    renderListings();
  });

  driveSlider.addEventListener("input", (e) => {
    document.getElementById("driveVal").textContent = `${parseFloat(e.target.value).toFixed(1)} Hours (4.5h for A+)`;
    renderListings();
  });

  // Dexterity Filter Buttons
  document.querySelectorAll(".filter-dex-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      const targetBtn = e.target.closest(".filter-dex-btn");
      if (!targetBtn) return;
      document.querySelectorAll(".filter-dex-btn").forEach(b => {
        b.className = "filter-dex-btn inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground font-medium transition-all";
      });
      targetBtn.className = "filter-dex-btn inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 bg-primary text-primary-foreground font-semibold shadow-sm transition-all";
      filteredDexterity = targetBtn.getAttribute("data-dex");
      renderListings();
    });
  });

  // Source Filter Buttons
  document.querySelectorAll(".filter-source-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      const targetBtn = e.target.closest(".filter-source-btn");
      if (!targetBtn) return;
      document.querySelectorAll(".filter-source-btn").forEach(b => {
        b.className = "filter-source-btn rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground transition-all";
      });
      targetBtn.className = "filter-source-btn rounded-md px-2.5 py-1 bg-primary text-primary-foreground font-semibold shadow-sm transition-all";
      filteredSource = targetBtn.getAttribute("data-source");
      renderListings();
    });
  });

  // Keyword Search Input
  const searchInput = document.getElementById("searchInput");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      searchQuery = e.target.value.trim().toLowerCase();
      renderListings();
    });
  }

  // Activity Filter Buttons (New Today / Price Drops / 30+ Days)
  document.querySelectorAll(".filter-activity-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      const targetBtn = e.target.closest(".filter-activity-btn");
      if (!targetBtn) return;
      document.querySelectorAll(".filter-activity-btn").forEach(b => {
        b.className = "filter-activity-btn rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground transition-all";
      });
      targetBtn.className = "filter-activity-btn rounded-md px-2.5 py-1 bg-card text-foreground font-semibold shadow-sm border border-border transition-all";
      filteredActivity = targetBtn.getAttribute("data-activity");
      renderListings();
    });
  });

  // Brand Filter Buttons (Multi-Select)
  const brandBtns = Array.from(document.querySelectorAll(".filter-brand-btn"));
  const specificBrandCount = brandBtns.filter(b => b.getAttribute("data-brand") !== "all").length;

  function syncBrandFilterUI() {
    const isAll = selectedBrands.size === 0;
    brandBtns.forEach(b => {
      const brand = b.getAttribute("data-brand");
      if (brand === "all") {
        b.className = isAll
          ? "filter-brand-btn rounded-md px-2.5 py-1 bg-card text-foreground font-semibold shadow-sm border border-border transition-all"
          : "filter-brand-btn rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground transition-all";
        b.setAttribute("aria-pressed", String(isAll));
      } else {
        const isActive = selectedBrands.has(brand);
        b.className = isActive
          ? "filter-brand-btn rounded-md px-2.5 py-1 bg-primary/15 text-primary font-semibold shadow-sm border border-primary/40 transition-all"
          : "filter-brand-btn rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground transition-all";
        b.setAttribute("aria-pressed", String(isActive));
      }
    });
  }

  brandBtns.forEach(btn => {
    btn.addEventListener("click", (e) => {
      const targetBtn = e.target.closest(".filter-brand-btn");
      if (!targetBtn) return;
      const brand = targetBtn.getAttribute("data-brand");
      if (brand === "all") {
        selectedBrands.clear();
      } else {
        if (selectedBrands.has(brand)) {
          selectedBrands.delete(brand);
        } else {
          selectedBrands.add(brand);
        }
        // Selecting every brand is equivalent to "All"
        if (selectedBrands.size >= specificBrandCount) {
          selectedBrands.clear();
        }
      }
      syncBrandFilterUI();
      renderListings();
    });
  });

  // Model Filter Buttons (All / ES-335 / ES-345)
  document.querySelectorAll(".filter-model-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      const targetBtn = e.target.closest(".filter-model-btn");
      if (!targetBtn) return;
      document.querySelectorAll(".filter-model-btn").forEach(b => {
        b.className = "filter-model-btn rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground transition-all";
      });
      targetBtn.className = "filter-model-btn rounded-md px-2.5 py-1 bg-card text-foreground font-semibold shadow-sm border border-border transition-all";
      filteredModel = targetBtn.getAttribute("data-model");
      renderListings();
    });
  });

  // Sort Dropdown
  document.getElementById("sortSelect").addEventListener("change", renderListings);

  // Finish & Spec Dropdowns
  const finishSelect = document.getElementById("finishSelect");
  const specSelect = document.getElementById("specSelect");
  if (finishSelect) {
    finishSelect.addEventListener("change", (e) => {
      filteredFinish = e.target.value;
      renderListings();
    });
  }
  if (specSelect) {
    specSelect.addEventListener("change", (e) => {
      filteredSpec = e.target.value;
      renderListings();
    });
  }

  // Shortlist Filter Toggle
  const shortlistFilterBtn = document.getElementById("shortlistFilterBtn");
  if (shortlistFilterBtn) {
    shortlistFilterBtn.addEventListener("click", () => {
      showShortlistOnly = !showShortlistOnly;
      shortlistFilterBtn.className = showShortlistOnly
        ? "inline-flex h-8 items-center gap-1.5 rounded-md border border-cherry/50 bg-cherry/15 px-2.5 text-xs font-semibold text-foreground transition-colors"
        : "inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-secondary px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors";
      renderListings();
    });
  }

  // Restore Hidden Listings Button
  const restoreHiddenBtn = document.getElementById("restoreHiddenBtn");
  if (restoreHiddenBtn) {
    restoreHiddenBtn.addEventListener("click", restoreHiddenListings);
  }

  // Card Grid <-> Compact Data Table Toggle
  const viewGridBtn = document.getElementById("viewGridBtn");
  const viewTableBtn = document.getElementById("viewTableBtn");
  if (viewGridBtn && viewTableBtn) {
    viewGridBtn.addEventListener("click", () => {
      viewMode = "grid";
      viewGridBtn.className = "inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-semibold bg-card text-foreground shadow-sm border border-border transition-all";
      viewTableBtn.className = "inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-all";
      renderListings();
    });
    viewTableBtn.addEventListener("click", () => {
      viewMode = "table";
      viewTableBtn.className = "inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-semibold bg-card text-foreground shadow-sm border border-border transition-all";
      viewGridBtn.className = "inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-all";
      renderListings();
    });
  }

  // Interactive UK Deal Map Modal
  const mapModal = document.getElementById("mapModal");
  const openMapBtn = document.getElementById("openMapBtn");
  const closeMapBtn = document.getElementById("closeMapBtn");
  if (mapModal && openMapBtn && closeMapBtn) {
    openMapBtn.addEventListener("click", () => {
      mapModal.classList.remove("hidden");
      renderUkMap();
      if (window.lucide) lucide.createIcons();
    });
    closeMapBtn.addEventListener("click", () => mapModal.classList.add("hidden"));
    mapModal.addEventListener("click", (e) => {
      if (e.target === mapModal) mapModal.classList.add("hidden");
    });
  }

  // Side-by-Side Shortlist Comparison Modal
  const compareModal = document.getElementById("compareModal");
  const openCompareBtn = document.getElementById("openCompareBtn");
  const closeCompareBtn = document.getElementById("closeCompareBtn");
  const clearShortlistBtn = document.getElementById("clearShortlistBtn");
  if (compareModal && openCompareBtn && closeCompareBtn) {
    openCompareBtn.addEventListener("click", () => {
      compareModal.classList.remove("hidden");
      renderCompareModal();
    });
    const closeCompare = () => {
      compareModal.classList.add("hidden");
      renderListings(); // Refresh subtle "Note" indicator on cards
    };
    closeCompareBtn.addEventListener("click", closeCompare);
    compareModal.addEventListener("click", (e) => {
      if (e.target === compareModal) closeCompare();
    });
    if (clearShortlistBtn) {
      clearShortlistBtn.addEventListener("click", () => {
        shortlistedIds.clear();
        saveUserSets();
        renderCompareModal();
        renderListings();
        showToast("Shortlist cleared");
      });
    }
  }

  // Checklist Dialog
  const modal = document.getElementById("checklistModal");
  document.getElementById("openChecklistBtn").addEventListener("click", () => modal.classList.remove("hidden"));
  document.getElementById("closeChecklistBtn").addEventListener("click", () => modal.classList.add("hidden"));
  document.getElementById("dismissChecklistBtn").addEventListener("click", () => modal.classList.add("hidden"));
  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.classList.add("hidden");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!modal.classList.contains("hidden")) modal.classList.add("hidden");
      if (mapModal && !mapModal.classList.contains("hidden")) mapModal.classList.add("hidden");
      if (compareModal && !compareModal.classList.contains("hidden")) {
        compareModal.classList.add("hidden");
        renderListings();
      }
    }
  });

  updateShortlistHiddenUI();

function isFacebookUrl(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return /^(?:[a-z0-9-]+\.)*(?:facebook\.com|fb\.com|fb\.me)$/.test(host);
  } catch {
    return false;
  }
}

function validateImportUrl(urlStr) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { valid: false, message: "Enter a valid listing URL starting with https:// or enter details manually below." };
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return { valid: false, message: "Listing URL must start with https:// or http://." };
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname || "/";
  if (isFacebookUrl(urlStr)) {
    const isItem = /\/marketplace\/(?:[^/?#]+\/)?item\/\d{8,20}/.test(path);
    const isShare = path.startsWith("/share/") || host.endsWith("fb.me");
    if (!isItem && !isShare) {
      return {
        valid: false,
        message: "Unsupported Facebook URL format. Paste a Marketplace item link (/marketplace/item/<id>) or mobile Share link (/share/...), or enter details manually below."
      };
    }
    return { valid: true, isFb: true };
  }
  if (host.includes("reverb.com") || host.includes("ebay.co.uk") || host.includes("ebay.com") || host.includes("gumtree.com")) {
    return { valid: true, isFb: false };
  }
  return {
    valid: false,
    message: "Auto-import supports Reverb, eBay UK, Gumtree, and Facebook Marketplace links. Enter listing details manually below to calculate Landed Cost."
  };
}

const QUICK_UK_CITIES = {
  hull: { pc: "HU1 1AA", coords: [53.7457, -0.3367] },
  somerset: { pc: "TA8 1PE", coords: [51.2383, -2.9972] },
  burnham: { pc: "TA8 1PE", coords: [51.2383, -2.9972] },
  leeds: { pc: "LS1 1AA", coords: [53.7960, -1.5478] },
  york: { pc: "YO1 7HH", coords: [53.9599, -1.0873] },
  sheffield: { pc: "S1 2GE", coords: [53.3811, -1.4701] },
  manchester: { pc: "M1 1AE", coords: [53.4808, -2.2426] },
  liverpool: { pc: "L1 8JQ", coords: [53.4046, -2.9872] },
  birmingham: { pc: "B1 1AA", coords: [52.4772, -1.8986] },
  bristol: { pc: "BS1 1AA", coords: [51.4545, -2.5879] },
  bath: { pc: "BA1 1AA", coords: [51.3811, -2.3590] },
  london: { pc: "SW1A 1AA", coords: [51.5014, -0.1419] },
  nottingham: { pc: "NG1 1AA", coords: [52.9536, -1.1505] },
  leicester: { pc: "LE1 1AA", coords: [52.6369, -1.1398] },
  newcastle: { pc: "NE1 1AA", coords: [54.9783, -1.6178] },
  cardiff: { pc: "CF10 1AA", coords: [51.4816, -3.1791] },
  edinburgh: { pc: "EH1 1AA", coords: [55.9533, -3.1883] },
  glasgow: { pc: "G1 1AA", coords: [55.8642, -4.2518] },
  taunton: { pc: "TA1 5LU", coords: [51.0150, -3.1030] },
  norwich: { pc: "NR1 1AA", coords: [52.6284, 1.2996] }
};

async function geocodeUkLocationClient(locInput) {
  const clean = (locInput || "").trim();
  if (!clean) return { postcode: "UK (TBC)", coords: null, displayLoc: "UK" };
  const low = clean.toLowerCase();
  for (const [k, v] of Object.entries(QUICK_UK_CITIES)) {
    if (low === k || low.includes(k)) {
      return { postcode: v.pc, coords: v.coords, displayLoc: clean };
    }
  }
  try {
    const pcNoSpace = clean.toUpperCase().replace(/\s+/g, "");
    if (/^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/.test(pcNoSpace)) {
      const r = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(clean)}`);
      const d = await r.json();
      if (d.status === 200 && d.result) {
        return { postcode: d.result.postcode, coords: [d.result.latitude, d.result.longitude], displayLoc: d.result.postcode };
      }
    } else if (/^[A-Z]{1,2}\d[A-Z\d]?$/.test(pcNoSpace)) {
      const r = await fetch(`https://api.postcodes.io/outcodes/${encodeURIComponent(pcNoSpace)}`);
      const d = await r.json();
      if (d.status === 200 && d.result) {
        return { postcode: pcNoSpace, coords: [d.result.latitude, d.result.longitude], displayLoc: pcNoSpace };
      }
    }
    const r = await fetch(`https://api.postcodes.io/places?q=${encodeURIComponent(clean)}&limit=1`);
    const d = await r.json();
    const place = d.result && d.result[0];
    if (place && place.latitude != null && place.longitude != null) {
      return { postcode: place.outcode || clean, coords: [place.latitude, place.longitude], displayLoc: clean };
    }
  } catch {}
  return { postcode: "UK (TBC)", coords: null, displayLoc: clean };
}

function buildClientManualDeal({ url, title, price, geo, hasCase, hasRepair }) {
  const tlow = title.toLowerCase();
  let brand = "Gibson USA Standard";
  if (tlow.includes("orville by gibson") || tlow.includes("obg")) brand = "Orville by Gibson";
  else if (tlow.includes("orville")) brand = "Orville MIJ";
  else if (tlow.includes("heritage") || tlow.includes("h-535")) brand = "Heritage H-535";
  else if (tlow.includes("tokai")) brand = "Tokai Japan";
  else if (tlow.includes("studio") && !tlow.includes("satin")) brand = "Gibson USA Studio";
  else if (/(custom shop|historic|1959|1963|murphy)/.test(tlow)) brand = "Gibson Custom Shop";

  const yearMatch = title.match(/\b(19[6-9]\d|20[0-2]\d)\b/);
  const year = yearMatch ? parseInt(yearMatch[1], 10) : null;
  let eraBadge = "ERA UNKNOWN";
  let eraBoost = 0.0;
  if (year && year >= 1990 && year <= 1999) { eraBadge = "GOOD WOOD (90s)"; eraBoost = 1.0; }
  else if (year && year >= 2013 && year <= 2018) { eraBadge = "MEMPHIS PEAK (13-18)"; eraBoost = 0.5; }
  else if (year) { eraBadge = `${year}`; }

  const isFb = url && isFacebookUrl(url);
  const fbMatch = (url || "").match(/\/marketplace\/(?:[^/?#]+\/)?item\/(\d{8,20})/);
  const cleanUrl = fbMatch ? `https://www.facebook.com/marketplace/item/${fbMatch[1]}/` : (url || "#");
  const id = fbMatch ? `fb_${fbMatch[1]}` : `${isFb ? "fb_manual" : "manual"}_${Date.now()}`;
  const is345 = /\b(es[\s-]?345|345)\b/i.test(title);
  const isLefty = /\b(left[\s-]?hand(ed)?|lh|lefty|southpaw)\b/i.test(title);

  return {
    id,
    title,
    price: parseFloat(price),
    model_family: is345 ? "ES-345" : "ES-335",
    source: isFb ? `Facebook (${geo.displayLoc})` : `Manual Import (${geo.displayLoc})`,
    url: cleanUrl,
    image_url: "https://images.unsplash.com/photo-1550291652-6ea9114a47b1?w=600",
    postcode: geo.postcode,
    coords: geo.coords,
    brand_tier: brand,
    year,
    era_badge: eraBadge,
    era_boost: eraBoost,
    era_notes: year ? `Production year ${year}` : "Manual entry",
    has_case: Boolean(hasCase),
    has_repair: Boolean(hasRepair),
    is_left_handed: isLefty,
    shipping_available: !isFb,
    shipping_cost: isFb ? 0.0 : 30.0,
    shipping_carrier: isFb ? "Collection in Person (Local)" : "Tracked & Insured Courier (£30)"
  };
}

  // Deal Importer (Reverb, eBay UK, Gumtree, Facebook Marketplace + Manual Override)
  const fbForm = document.getElementById("fbImportForm");
  const urlInput = document.getElementById("fbUrlInput");
  const locInput = document.getElementById("fbLocInput");
  const importBtn = document.getElementById("fbImportBtn");
  const errorBanner = document.getElementById("importErrorBanner");
  const errorText = document.getElementById("importErrorText");
  const dismissErrorBtn = document.getElementById("dismissImportErrorBtn");
  const manualPanel = document.getElementById("importManualPanel");
  const toggleManualBtn = document.getElementById("toggleManualImportBtn");
  const manualTitleInput = document.getElementById("manualTitleInput");
  const manualPriceInput = document.getElementById("manualPriceInput");
  const manualLocInput = document.getElementById("manualLocInput");
  const manualHasCase = document.getElementById("manualHasCase");
  const manualHasRepair = document.getElementById("manualHasRepair");

  function upsertListingInFeed(item) {
    rawListings = rawListings.filter(d => d.id !== item.id);
    rawListings.unshift(item);
    renderListings();
  }

  function showImportError(msg) {
    if (errorBanner && errorText) {
      errorText.textContent = msg;
      errorBanner.classList.remove("hidden");
      if (window.lucide) lucide.createIcons();
    } else {
      showToast(`❌ ${msg}`);
    }
  }

  function hideImportError() {
    if (errorBanner) errorBanner.classList.add("hidden");
  }

  function openManualPanel({ title, price, location } = {}) {
    if (!manualPanel) return;
    manualPanel.classList.remove("hidden");
    if (title && manualTitleInput) manualTitleInput.value = title;
    if (price && manualPriceInput) manualPriceInput.value = price;
    if (location && manualLocInput && !manualLocInput.value.trim()) {
      manualLocInput.value = location;
    } else if (manualLocInput && !manualLocInput.value.trim() && locInput && locInput.value.trim()) {
      manualLocInput.value = locInput.value.trim();
    }
    if (window.lucide) lucide.createIcons();
  }

  if (dismissErrorBtn) {
    dismissErrorBtn.addEventListener("click", hideImportError);
  }

  if (toggleManualBtn && manualPanel) {
    toggleManualBtn.addEventListener("click", () => {
      const willOpen = manualPanel.classList.contains("hidden");
      if (willOpen) {
        openManualPanel();
      } else {
        manualPanel.classList.add("hidden");
      }
    });
  }

  if (fbForm) {
    fbForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const targetUrl = urlInput.value.trim();
      const loc = (locInput.value.trim() || "");
      if (!targetUrl) return;

      hideImportError();
      const check = validateImportUrl(targetUrl);
      if (!check.valid) {
        showImportError(check.message);
        openManualPanel({ location: loc });
        return;
      }

      if (window.location.hostname.includes("github.io")) {
        showImportError("Automated Facebook/URL scraping requires the local Deal Radar server (localhost:8000) with APIFY_TOKEN. Enter the title and asking price below to calculate Landed Cost here!");
        openManualPanel({ location: loc || currentHub });
        return;
      }

      const origBtn = importBtn.innerHTML;
      importBtn.innerHTML = check.isFb
        ? `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Importing from Facebook...</span>`
        : `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Importing listing...</span>`;
      importBtn.disabled = true;
      if (window.lucide) lucide.createIcons();

      const controller = new AbortController();
      const timeoutMs = check.isFb ? 65000 : 25000;
      const timerId = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const resp = await fetch(
          `/api/import_deal?url=${encodeURIComponent(targetUrl)}&location=${encodeURIComponent(loc)}`,
          { signal: controller.signal }
        );
        const text = await resp.text();
        let result = null;
        try {
          if (text && (text.trim().startsWith("{") || text.trim().startsWith("["))) {
            result = JSON.parse(text);
          }
        } catch {
          result = null;
        }

        if (result && result.status === "ok" && result.item) {
          upsertListingInFeed(result.item);
          urlInput.value = "";
          hideImportError();
          if (manualPanel) manualPanel.classList.add("hidden");
          showToast(`✅ Added Deal: ${result.item.title}`);
        } else {
          if (result && result.canonical_url && urlInput) {
            urlInput.value = result.canonical_url;
          }
          const errMsg = (result && result.message)
            ? result.message
            : "Could not automatically extract this listing. Enter the title and price manually below to calculate Landed Cost.";
          showImportError(errMsg);
          openManualPanel({
            title: result && result.partial ? result.partial.title : "",
            price: result && result.partial ? result.partial.price : "",
            location: (result && result.partial && result.partial.location) || loc
          });
        }
      } catch (err) {
        const errMsg = err.name === "AbortError"
          ? "Facebook import timed out waiting for Apify. Try again or enter the listing title & price manually below."
          : `Could not reach the local import server (${err.message}). Enter the listing details manually below.`;
        showImportError(errMsg);
        openManualPanel({ location: loc });
      } finally {
        clearTimeout(timerId);
        importBtn.innerHTML = origBtn;
        importBtn.disabled = false;
        if (window.lucide) lucide.createIcons();
      }
    });
  }

  if (manualPanel) {
    manualPanel.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = (manualTitleInput.value || "").trim();
      const priceVal = parseFloat(manualPriceInput.value);
      const loc = (manualLocInput.value.trim() || locInput.value.trim() || currentHub);
      const targetUrl = (urlInput.value || "").trim();
      const hasCase = manualHasCase ? manualHasCase.checked : true;
      const hasRepair = manualHasRepair ? manualHasRepair.checked : false;

      if (!title || isNaN(priceVal) || priceVal <= 0) {
        showImportError("Enter a guitar title and positive asking price (£) to calculate Landed Cost.");
        return;
      }

      const calcBtn = document.getElementById("manualCalcBtn");
      const origCalc = calcBtn.innerHTML;
      calcBtn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Calculating Landed Cost...</span>`;
      calcBtn.disabled = true;
      if (window.lucide) lucide.createIcons();

      try {
        if (!window.location.hostname.includes("github.io")) {
          const resp = await fetch("/api/import_deal", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              manual: true,
              url: targetUrl,
              title,
              price: priceVal,
              location: loc,
              has_case: hasCase,
              has_repair: hasRepair
            })
          });
          const result = await resp.json();
          if (result && result.status === "ok" && result.item) {
            upsertListingInFeed(result.item);
            hideImportError();
            manualPanel.classList.add("hidden");
            manualTitleInput.value = "";
            manualPriceInput.value = "";
            urlInput.value = "";
            showToast(`✅ Added Deal: ${result.item.title}`);
            return;
          }
        }

        // Static host or server unavailable -> client-side geocoding + localStorage persistence
        const geo = await geocodeUkLocationClient(loc);
        const item = buildClientManualDeal({ url: targetUrl, title, price: priceVal, geo, hasCase, hasRepair });
        saveLocalImport(item);
        upsertListingInFeed(item);
        hideImportError();
        manualPanel.classList.add("hidden");
        manualTitleInput.value = "";
        manualPriceInput.value = "";
        urlInput.value = "";
        showToast(`✅ Added Deal: ${item.title}`);
      } catch (err) {
        showImportError(`Manual import failed: ${err.message}`);
      } finally {
        calcBtn.innerHTML = origCalc;
        calcBtn.disabled = false;
        if (window.lucide) lucide.createIcons();
      }
    });
  }

  // Manual Scan Trigger Button
  const scanNowBtn = document.getElementById("scanNowBtn");
  const scanSpinner = document.getElementById("scanSpinner");
  const scanBtnText = document.getElementById("scanBtnText");
  if (scanNowBtn) {
    scanNowBtn.addEventListener("click", async () => {
      if (window.location.hostname.includes("github.io")) {
        await loadDeals();
        showToast("Feed refreshed! Cloud auto-scans run every 30 mins via GitHub Actions.");
        return;
      }
      scanNowBtn.disabled = true;
      if (scanSpinner) scanSpinner.classList.add("animate-spin");
      if (scanBtnText) scanBtnText.textContent = "Scanning UK Feed...";
      showToast("Sweeping Indie Shops, eBay UK & Reverb in background...");
      try {
        await fetch("/api/scan_now");
        // Poll for fresh results after 4s and 8s
        setTimeout(loadDeals, 4000);
        setTimeout(() => {
          loadDeals();
          showToast("✅ Scan complete! Latest deals updated.");
          if (scanSpinner) scanSpinner.classList.remove("animate-spin");
          if (scanBtnText) scanBtnText.textContent = "Scan Live Deals";
          scanNowBtn.disabled = false;
        }, 8000);
      } catch (err) {
        showToast("❌ Could not trigger scan: " + err.message);
        if (scanSpinner) scanSpinner.classList.remove("animate-spin");
        if (scanBtnText) scanBtnText.textContent = "Scan Live Deals";
        scanNowBtn.disabled = false;
      }
    });
  }

  // Auto-refresh feed quietly in background every 60 seconds
  setInterval(() => {
    loadDeals();
  }, 60000);

  // Quick Filter Presets & Reset Filters
  const presetBtns = Array.from(document.querySelectorAll(".filter-preset-btn"));

  function syncPresetUI() {
    presetBtns.forEach(b => {
      const p = b.getAttribute("data-preset");
      const isActive = (activePreset === p);
      b.className = isActive
        ? "filter-preset-btn rounded-full border border-primary/50 bg-primary/15 px-2.5 py-1 text-[11px] font-semibold text-primary shadow-sm transition-all"
        : "filter-preset-btn rounded-full border border-border bg-secondary/70 px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:border-primary/40 transition-all";
      b.setAttribute("aria-pressed", String(isActive));
    });
  }

  function setActivityUI(val) {
    filteredActivity = val;
    document.querySelectorAll(".filter-activity-btn").forEach(b => {
      const active = b.getAttribute("data-activity") === val;
      b.className = active
        ? "filter-activity-btn rounded-md px-2.5 py-1 bg-card text-foreground font-semibold shadow-sm border border-border transition-all"
        : "filter-activity-btn rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground transition-all";
    });
  }

  function setPriceSliderUI(val) {
    if (!priceSlider || !priceVal) return;
    priceSlider.value = String(val);
    priceVal.textContent = Number(val) >= 5000 ? "£5,000+ (No Limit)" : `£${Number(val).toLocaleString()}`;
  }

  presetBtns.forEach(btn => {
    btn.addEventListener("click", (e) => {
      const targetBtn = e.target.closest(".filter-preset-btn");
      if (!targetBtn) return;
      const preset = targetBtn.getAttribute("data-preset");
      const sortEl = document.getElementById("sortSelect");

      if (activePreset === preset) {
        // Toggle off preset
        activePreset = null;
        if (preset === "under2k") setPriceSliderUI(5000);
        if (preset === "drops") setActivityUI("all");
      } else {
        // Reset previous preset side-effects cleanly
        if (activePreset === "under2k") setPriceSliderUI(5000);
        if (activePreset === "drops") setActivityUI("all");

        activePreset = preset;
        if (preset === "under2k") {
          setPriceSliderUI(2000);
          if (sortEl) sortEl.value = "true_cost_asc";
        } else if (preset === "local") {
          if (sortEl) sortEl.value = "distance_asc";
        } else if (preset === "vintage_era") {
          if (sortEl) sortEl.value = "true_cost_asc";
        } else if (preset === "save_direct") {
          if (sortEl) sortEl.value = "true_cost_asc";
        } else if (preset === "lightweight") {
          if (sortEl) sortEl.value = "weight_asc";
        } else if (preset === "drops") {
          setActivityUI("drops");
          if (sortEl) sortEl.value = "true_cost_asc";
        }
      }
      syncPresetUI();
      renderListings();
    });
  });

  const resetFiltersBtn = document.getElementById("resetFiltersBtn");
  if (resetFiltersBtn) {
    resetFiltersBtn.addEventListener("click", () => {
      activePreset = null;
      selectedBrands.clear();
      filteredModel = "all";
      filteredFinish = "all";
      filteredSpec = "all";
      filteredSource = "all";
      filteredActivity = "all";
      filteredDexterity = "right";
      showShortlistOnly = false;
      searchQuery = "";
      if (searchInput) searchInput.value = "";
      if (finishSelect) finishSelect.value = "all";
      if (specSelect) specSelect.value = "all";
      setPriceSliderUI(5000);
      const sortEl = document.getElementById("sortSelect");
      if (sortEl) sortEl.value = "true_cost_asc";

      syncPresetUI();
      syncBrandFilterUI();
      setActivityUI("all");
      document.querySelectorAll(".filter-source-btn").forEach(b => {
        const active = b.getAttribute("data-source") === "all";
        b.className = active
          ? "filter-source-btn rounded-md px-2.5 py-1 bg-primary text-primary-foreground font-semibold shadow-sm transition-all"
          : "filter-source-btn rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground transition-all";
      });
      document.querySelectorAll(".filter-model-btn").forEach(b => {
        const active = b.getAttribute("data-model") === "all";
        b.className = active
          ? "filter-model-btn rounded-md px-2.5 py-1 bg-card text-foreground font-semibold shadow-sm border border-border transition-all"
          : "filter-model-btn rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground transition-all";
      });
      document.querySelectorAll(".filter-dex-btn").forEach(b => {
        const active = b.getAttribute("data-dex") === "right";
        b.className = active
          ? "filter-dex-btn inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 bg-primary text-primary-foreground font-semibold shadow-sm transition-all"
          : "filter-dex-btn inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground font-medium transition-all";
      });
      if (shortlistFilterBtn) {
        shortlistFilterBtn.className = "inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-secondary px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors";
      }
      renderListings();
      showToast("Filters reset to default");
    });
  }

  function restoreFilterState() {
    try {
      const saved = JSON.parse(localStorage.getItem(FILTER_STORAGE_KEY) || "null");
      if (!saved || typeof saved !== "object") return;
      isRestoringFilters = true;

      if (saved.currentHub === "Somerset" && hubSomersetBtn) {
        hubSomersetBtn.click();
      }
      if (Array.isArray(saved.selectedBrands)) {
        selectedBrands = new Set(saved.selectedBrands);
        syncBrandFilterUI();
      }
      if (saved.filteredSource) {
        const srcBtn = document.querySelector(`.filter-source-btn[data-source="${saved.filteredSource}"]`);
        if (srcBtn) srcBtn.click();
      }
      if (saved.filteredModel) {
        const modBtn = document.querySelector(`.filter-model-btn[data-model="${saved.filteredModel}"]`);
        if (modBtn) modBtn.click();
      }
      if (saved.filteredFinish && finishSelect) {
        filteredFinish = saved.filteredFinish;
        finishSelect.value = saved.filteredFinish;
      }
      if (saved.filteredSpec && specSelect) {
        filteredSpec = saved.filteredSpec;
        specSelect.value = saved.filteredSpec;
      }
      if (saved.filteredActivity) {
        setActivityUI(saved.filteredActivity);
      }
      if (saved.filteredDexterity) {
        const dexBtn = document.querySelector(`.filter-dex-btn[data-dex="${saved.filteredDexterity}"]`);
        if (dexBtn) dexBtn.click();
      }
      if (saved.maxPrice != null) setPriceSliderUI(saved.maxPrice);
      if (saved.mpg != null && mpgSlider) {
        mpgSlider.value = String(saved.mpg);
        document.getElementById("mpgVal").textContent = `${saved.mpg} MPG`;
      }
      if (saved.fuel != null && fuelSlider) {
        fuelSlider.value = String(saved.fuel);
        document.getElementById("fuelVal").textContent = `£${parseFloat(saved.fuel).toFixed(2)} / L`;
      }
      if (saved.drive != null && driveSlider) {
        driveSlider.value = String(saved.drive);
        document.getElementById("driveVal").textContent = `${parseFloat(saved.drive).toFixed(1)} Hours (4.5h for A+)`;
      }
      if (saved.sort) {
        const sortEl = document.getElementById("sortSelect");
        if (sortEl) sortEl.value = saved.sort;
      }
      if (saved.viewMode === "table" && viewTableBtn) {
        viewTableBtn.click();
      }
      if (saved.showShortlistOnly && shortlistFilterBtn) {
        shortlistFilterBtn.click();
      }
      if (saved.activePreset) {
        activePreset = saved.activePreset;
        syncPresetUI();
      }
    } catch {}
    finally {
      isRestoringFilters = false;
      updateResetButtonVisibility();
    }
  }

  // Initialize
  restoreFilterState();
  loadDeals();
});
