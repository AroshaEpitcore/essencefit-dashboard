/*
 * Fardar delivery branches (name + up to two contact numbers), from
 * https://www.fdedomestic.com/all_branches.php
 *
 * Used to attach the customer's NEAREST branch + phone numbers to the
 * post-order delivery notice, so they can reach their local branch if there's a
 * problem. We only have branch TOWN names (no coordinates), so "nearest" is a
 * best-effort match of a branch town appearing in the delivery address, with a
 * guard against false hits like "Galle Road" in a Colombo address. If we can't
 * confidently match, we attach nothing (the notice still goes out).
 */

export type FardarBranch = { name: string; contacts: string[] };

// [name, contact1, contact2]. "0000000000" / "*" cleaned below.
const RAW: [string, string, string][] = [
  ["Akkaraipattu", "0760470972", "0760470972"],
  ["Akurana", "0812304154", "0763286123"],
  ["Ambalangoda", "0912253779", "0760980148"],
  ["Ampara", "0632240020", "0760980007"],
  ["Anuradhapura", "0252237129", "0761488100"],
  ["Avissawella", "0362232220", "0760980015"],
  ["Baddegama", "0912298488", "0764424450"],
  ["Badulla", "0552233003", "0760039545"],
  ["Balangoda", "0452288365", "0760980168"],
  ["Bandarawela", "0572221153", "0761489697"],
  ["Batticaloa", "0652227150", "0761489689"],
  ["Bibile", "0552266628", "0763438757"],
  ["Biyagama", "0112465747", "0760980073"],
  ["Bulathsinhala", "0342283229", "0741275981"],
  ["Chilaw", "0322220244", "0761489678"],
  ["City Office", "0112682300", "0760980030"],
  ["Dambulla", "0662284090", "0761489673"],
  ["Dehiaththakandiya", "0272250146", "0760980109"],
  ["Dharga Town", "0342215331", "0760980033"],
  ["Digana", "0812081035", "0775278044"],
  ["Divulapitiya", "0312263029", "0760980013"],
  ["Eheliyagoda", "0362263021", "0767339702"],
  ["Embilipitiya", "0472264129", "0761375137"],
  ["Fardar International", "0779607472", "0779607472"],
  ["Galle", "0912222882", "0760980141"],
  ["Gampola", "0812352387", "0760980165"],
  ["Hambanthota", "0472231971", "0765467932"],
  ["Hanwella", "0362250613", "0761480229"],
  ["Hatton", "0512230510", "0760979987"],
  ["Hingurakgoda", "0272246269", "0768178541"],
  ["Homagama", "0112042464", "0761488099"],
  ["Horana", "0342265022", "0760980166"],
  ["Imaduwa", "0912222973", "0771079728"],
  ["Jaffna", "0212211080", "0761489666"],
  ["Kahatagasdigiliya", "0000000000", "0767855925"],
  ["Kahawatta", "0452271424", "0768178531"],
  ["Kalawana", "0452121883", "0763865071"],
  ["Kalmunai", "0672050849", "0760980188"],
  ["Kalutara", "0342220210", "0762405912"],
  ["Kandy", "0812071766", "0761488112"],
  ["Kantale", "0262056050", "0760980092"],
  ["Katunayake", "0112258756", "0776336720"],
  ["Kebithigollewa", "0252228942", "0769019870"],
  ["Kegalle", "0352225027", "0760980053"],
  ["Kekirawa", "0252263864", "0772940368"],
  ["Kilinochchi", "0212282528", "0760980133"],
  ["Kirindiwela", "0775267481", "0775267481"],
  ["Kodikamam", "0212050695", "0761489674"],
  ["Kohuwala", "0112812512", "0761488089"],
  ["Kotte", "0112820368", "0760980082"],
  ["Kuliyapitiya", "0373155373", "0760980065"],
  ["Kurunegala", "0372222842", "0761488088"],
  ["Mahawa", "0372041462", "0766248815"],
  ["Mahiyanganaya", "0552257075", "0760980077"],
  ["Malabe", "0112413978", "0768178560"],
  ["Mannar", "0232223205", "0760980023"],
  ["Matale", "0662224034", "0760980043"],
  ["Matara", "0412230060", "0760980054"],
  ["Matugama", "0342210998", "0760980178"],
  ["Mawanella", "0352247657", "0776441459"],
  ["Mawathagama", "0372041516", "0767087041"],
  ["Medawachchiya", "0252245362", "0761489672"],
  ["Melsiripura", "0372064199", "0760980068"],
  ["Monaragala", "0552276492", "0760980003"],
  ["Morawaka", "0552276492", "0771200019"],
  ["Mullaitivu", "0212290874", "0771200054"],
  ["Narammala", "0372248898", "0761375126"],
  ["Nawalapitiya", "0542050678", "0776919366"],
  ["Negombo", "0312121323", "0769048570"],
  ["Nelliady", "0212050986", "0764424468"],
  ["Nikaweratiya", "0372053038", "0768178565"],
  ["Nuwara Eliya", "0522235974", "0764424460"],
  ["Panadura", "0382232022", "0760980047"],
  ["Pannipitiya", "0112847642", "0779635648"],
  ["Pasyala", "0332286758", "0760980137"],
  ["Peradeniya", "0812573582", "0760980153"],
  ["Piliyandala", "0112613463", "0764424452"],
  ["Polonnaruwa", "0272223430", "0760980185"],
  ["Pottuvil", "0632050173", "0761488121"],
  ["Puttalam", "0322265525", "0761489677"],
  ["Ranna", "0473121680", "0760980155"],
  ["Ratmalana", "0112718683", "0772783028"],
  ["Ratnapura", "0452121545", "0771200069"],
  ["Rikillagaskada", "0812081960", "0762403324"],
  ["Siyambalanduwa", "0552275260", "0761488113"],
  ["Thambuttegama", "0252276579", "0761393780"],
  ["Tissamaharama", "0760980040", "0760980027"],
  ["Trincomalee", "0262228052", "0760980052"],
  ["Uragasmanhandiya", "0912265768", "0761480248"],
  ["Valaichchenai", "0652051629", "0741307498"],
  ["Vavuniya", "0242280010", "0764424465"],
  ["Walapane", "0769388039", "0769388039"],
  ["Walasmulla", "0472249844", "0760980139"],
  ["Wariyapola", "0372273064", "0768178532"],
  ["Wattala", "0112982737", "0761480250"],
  ["Welimada", "0572243279", "0760980156"],
  ["Wellampitiya", "0112547685", "0762405833"],
  ["Wellawaya", "0552275036", "0760980085"],
  ["Wennappuwa", "0312249596", "0771200073"],
  ["Yakkala", "0332230805", "0760979986"],
  ["Yatiyanthota", "0760980086", "0760980086"],
];

export const FARDAR_BRANCHES: FardarBranch[] = RAW.map(([name, c1, c2]) => {
  const clean = (c: string) => c.replace(/[^\d]/g, "");
  const list = [clean(c1), clean(c2)]
    .filter((c) => c && !/^0+$/.test(c)) // drop blanks + all-zero placeholders
    .filter((c, i, a) => a.indexOf(c) === i); // de-dupe
  return { name, contacts: list };
});

// Branches that aren't a town a customer would write in their address — excluded
// from town matching (Colombo addresses map to City Office via the alias below).
const NON_TOWN = new Set(["City Office", "Fardar International"]);

// Common area words that aren't a branch themselves → their best branch.
const ALIASES: Record<string, string> = {
  colombo: "City Office",
  colombo1: "City Office",
  col: "City Office",
  nugegoda: "Kohuwala",
  dehiwala: "Ratmalana",
  "mount lavinia": "Ratmalana",
  moratuwa: "Ratmalana",
  maharagama: "Pannipitiya",
  nawala: "Kotte",
  rajagiriya: "Kotte",
  kaduwela: "Malabe",
};

const ROAD_AFTER = /^(road|rd|mawatha|mw|street|st|lane|ln|paara|para|veediya|veedi)\b/;

function normalize(s: string): string {
  return ` ${(s || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim()} `;
}

/**
 * Best-effort nearest Fardar branch for a delivery address. Matches a branch
 * town (or a known area alias) appearing as a WHOLE word, skipping cases where
 * the town is really a road name ("Galle Road"). When several towns appear, the
 * LAST one wins (SL addresses end with the destination town). Returns null when
 * nothing matches confidently. Pure + DB-free → unit-testable.
 */
export function findNearestFardarBranch(address: string | null | undefined): FardarBranch | null {
  const hay = normalize(address || "");
  if (hay.trim().length < 2) return null;

  const byName = new Map(FARDAR_BRANCHES.map((b) => [b.name, b]));
  // Wrapped in an object so TS keeps the property's type across the closure
  // (a plain `let` would be narrowed to `null` and break the assignment type).
  const state: { best: { branch: FardarBranch; at: number } | null } = { best: null };

  const consider = (term: string, branchName: string) => {
    const re = new RegExp(`\\b${term.replace(/\s+/g, "\\s+")}\\b`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(hay))) {
      // Skip if the matched town is immediately followed by a road word.
      const after = hay.slice(m.index + m[0].length).replace(/^\s+/, "");
      if (ROAD_AFTER.test(after)) continue;
      const branch = byName.get(branchName);
      if (branch && (!state.best || m.index > state.best.at)) {
        state.best = { branch, at: m.index };
      }
    }
  };

  for (const b of FARDAR_BRANCHES) {
    if (NON_TOWN.has(b.name)) continue;
    consider(b.name.toLowerCase(), b.name);
  }
  for (const [alias, branchName] of Object.entries(ALIASES)) {
    consider(alias, branchName);
  }

  return state.best ? state.best.branch : null;
}

/** Sinhala notice block naming the customer's nearest branch + its numbers.
 *  Returns "" when no branch matched (so the caller appends nothing). */
export function fardarBranchNotice(address: string | null | undefined): string {
  const b = findNearestFardarBranch(address);
  if (!b || !b.contacts.length) return "";
  return (
    `\n\n📍 ඔබට ළඟම Fardar ශාඛාව: *${b.name}*\n` +
    `☎️ ${b.contacts.join(" / ")}\n` +
    `(බෙදාහැරීම සම්බන්ධ ගැටළුවකදී මෙම ශාඛාව අමතන්න)`
  );
}

// Marker phrase inside BRANCH_AREA_ASK so the webhook can tell that the bot just
// asked for the area and treat the customer's next message as their town.
export const BRANCH_ASK_MARKER = "ඔබගේ නගරය / ප්‍රදේශය කියන්න";

export const BRANCH_AREA_ASK =
  "ඔබගේ Parcel එක යන ළඟම Fardar ශාඛාව කියන්නම් 🙏\n\n" +
  `${BRANCH_ASK_MARKER} (උදා: Matara / Kandy / Negombo).`;

/** Full Sinhala answer naming the branch AND its contact numbers. */
export function formatBranchAnswer(b: FardarBranch): string {
  return (
    `📍 ඔබගේ ප්‍රදේශයට ළඟම Fardar ශාඛාව: *${b.name}*\n` +
    `☎️ ${b.contacts.join(" / ")}\n\n` +
    `බෙදාහැරීම සම්බන්ධ ඕනෑම ගැටළුවකට මෙම ශාඛාව අමතන්න පුළුවන් 😊`
  );
}

/** First branch found scanning user messages newest→oldest (their address). */
export function firstBranchInTexts(texts: string[]): FardarBranch | null {
  for (const t of texts) {
    const b = findNearestFardarBranch(t);
    if (b) return b;
  }
  return null;
}
