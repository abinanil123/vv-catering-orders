/**
 * VV Catering — App Configuration
 * No plaintext passwords or GitHub tokens are stored here.
 */
window.VV_CONFIG = {
  business: {
    name: "VV Catering",
    tagline: "We and Gathering",
    location: "Marmakottam, Kanjiramkulam",
    phones: ["+91 8281857273", "+91 9072721633"],
    pickupNote: "Pickup Only — No Home Delivery",
    packagingNote: "Packed in food-grade containers",
  },

  defaultEvent: {
    title: "Christmas 2026 Special",
    date: "25-12-2026",
    orderPrefix: "VV",
  },

  // Pre-loaded items from poster + paper sheets. Unlimited items can be added/edited in Settings → Menu.
  defaultMenu: [
    {
      id: "chicken-dum-biriyani",
      name: "Chicken Dum Biriyani",
      price: 280,
      unit: "KG",
      active: true,
      keywords: ["biriyani", "biryani", "chicken biriyani", "chicken biryani", "dum", "cb"],
    },
    {
      id: "big-rice",
      name: "Big Rice",
      price: 0,
      unit: "KG",
      active: true,
      keywords: ["big rice", "bigrice"],
    },
    {
      id: "beef-fry",
      name: "Beef Fry",
      price: 750,
      unit: "KG",
      active: true,
      keywords: ["beef", "beef fry", "bf"],
    },
    {
      id: "chicken-fry",
      name: "Chicken Fry",
      price: 600,
      unit: "KG",
      active: true,
      keywords: ["chicken fry", "cf", "fry"],
    },
    {
      id: "payasam",
      name: "Payasam",
      price: 0,
      unit: "L",
      active: true,
      keywords: ["payasam", "payasa"],
    },
  ],

  // Payment & Google Review defaults (editable anytime in Settings → Payment & Links)
  defaultPaymentLinks: {
    upiId: "",
    upiName: "VV Catering",
    googleReviewUrl: "",
  },

  // Client-side salted SHA-256 hash for fast UX unlock.
  // Real server-side protection is enforced in firestore.rules and apps-script/Code.gs.
  auth: {
    salt: "vv-catering-2026",
    pinHash: "eeac151d5b3a9d767fb9fb41f2839ea87fccd9c2e13bebf37162a5ab4b0d6406",
    maxAttempts: 5,
    lockoutSeconds: 60,
  },

  // Pre-configured cloud endpoints (both are safe as public client identifiers:
  // Firebase is protected by firestore.rules; Google Sheets verifies TEAM_PIN server-side).
  firebase: {
    apiKey: "AIzaSyCbrqeHshfNVmr-cp6Ii_n_6R2uYZrW2yU",
    authDomain: "christmass-edcb8.firebaseapp.com",
    projectId: "christmass-edcb8",
    storageBucket: "christmass-edcb8.firebasestorage.app",
    messagingSenderId: "217695159419",
    appId: "1:217695159419:web:1193c7a39fc59add1d8ede",
    measurementId: "G-433GEM55ST",
    sharedEmail: "",
  },

  googleSheets: {
    // Deployed Google Apps Script Web App URL (see apps-script/Code.gs)
    webAppUrl: "https://script.google.com/macros/s/AKfycbwQA9j8LFlQz9t-0oj2o8XWpunhZe2y5tf6bsA7TFbdMZsylNVO0uX0DO-XIMFkUBS00Q/exec",
  },
};
