/**
 * VV Catering — Christmas 2026 Pre-loaded Orders (33 orders from paper sheets)
 * Split quantities (e.g. 3+1.5, 2+1, 1.5+2) are intentionally kept as separate item entries.
 * Big Rice and Payasam prices are set to 0 (TBD — update anytime in Settings → Menu).
 */
window.VV_SEED_VERSION = "2026-12-25-v1";

(function () {
  const T = "2026-12-25T00:30:00.000Z";
  const B = (qty) => ({ menuId: "chicken-dum-biriyani", name: "Chicken Dum Biriyani", qty, unit: "KG", price: 280 });
  const BR = (qty) => ({ menuId: "big-rice", name: "Big Rice", qty, unit: "KG", price: 0 });
  const BF = (qty) => ({ menuId: "beef-fry", name: "Beef Fry", qty, unit: "KG", price: 750 });
  const CF = (qty) => ({ menuId: "chicken-fry", name: "Chicken Fry", qty, unit: "KG", price: 600 });
  const PY = (qty) => ({ menuId: "payasam", name: "Payasam", qty, unit: "L", price: 0 });

  function make(num, name, phone, items, notes = "") {
    return {
      id: `seed_${String(num).padStart(3, "0")}`,
      code: `#VV-${String(num).padStart(3, "0")}`,
      name,
      phone,
      items,
      advance: 0,
      paymentMethod: "unpaid",
      status: "pending",
      notes,
      createdAt: T,
      updatedAt: T,
    };
  }

  window.VV_SEED_ORDERS = [
    make(1, "9746851685", "919746851685", [B(2), BF(2.5)], "Phone-only order"),
    make(2, "Shiju Seminary", "", [B(1), BF(1)]),
    make(3, "Mani Vegetable", "", [B(3), B(1.5)], "⚠️ RECALL: Confirm 3 + 1.5 KG split (diary: 5 pax + 2 pax)"),
    make(4, "Pradeep Cong", "", [B(2.5), PY(1)], "Payasam price TBD"),
    make(5, "Lawrence Kochichan", "", [B(2), B(1), BF(1)], "Keep split: 2 KG + 1 KG"),
    make(6, "Rajasimhan", "", [B(2), CF(0.5)]),
    make(7, "Madhu", "", [B(4)]),
    make(8, "Sunil Police", "", [BF(1)]),
    make(9, "Roy Chani", "", [B(2), B(1)], "⚠️ RECALL: Confirm 2 + 1 KG (diary only shows 2 KG)"),
    make(10, "9495824993", "919495824993", [B(4)], "Phone-only order"),
    make(11, "Raju Anand Member", "", [B(2)]),
    make(12, "8891771323", "918891771323", [B(3), CF(1), PY(1)], "Phone-only • Payasam price TBD"),
    make(13, "Baiju Meppuram", "", [B(3), CF(0.5)], "⚠️ RECALL: Confirm 3 KG or 1 KG Biriyani (diary says 1 KG)"),
    make(14, "Ettukutty Bakery", "", [B(3)]),
    make(15, "Jolly", "", [B(2), BF(0.5), CF(1), PY(2)], "Payasam price TBD"),
    make(16, "Renjin", "", [B(3), BF(0.5), CF(0.5)]),
    make(17, "Manju", "", [B(2)]),
    make(18, "Aneesh Raj T.D.", "", [BF(1), CF(2)]),
    make(19, "Arun Matha", "", [B(1)]),
    make(20, "Noble Raj", "", [B(4)]),
    make(21, "Jose Thirupuram", "", [B(2), BF(0.5)]),
    make(22, "Arun (Manu)", "", [B(3), BF(0.5)]),
    make(23, "Shiju", "", [B(3)]),
    make(24, "Sunil", "", [B(2)]),
    make(25, "Chandran Mankottam", "", [B(12), BF(2.5), CF(1)], "⚠️ RECALL: 6×2 KG = 12 KG Biriyani, 2.5 KG Beef (diary: 2 KG / 4 nos, 2 KG Beef)"),
    make(26, "Aston Raj (wife)", "", [BF(1)], "⚠️ RECALL: Confirmed Beef Fry — verify no Chicken Fry (diary says 1 KG Ckn Fry)"),
    make(27, "Roy Stephen", "", [B(2), BF(0.5), CF(1)]),
    make(28, "Joy K. Johnson", "", [B(4), CF(1)]),
    make(29, "Sanal", "", [B(1), CF(1)]),
    make(30, "Adarsh", "", [BR(1.5), BR(2)], "Keep split: 1.5 KG + 2 KG Big Rice • Price TBD"),
    make(31, "Ajay Matha", "", [B(2), CF(1)]),
    make(32, "Aneesh", "", [BF(0.5), CF(0.5)]),
    make(33, "Aji Chani", "", [B(2)]),
  ];
})();
