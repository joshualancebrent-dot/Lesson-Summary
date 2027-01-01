import fs from "node:fs";
import path from "node:path";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  throw new Error("Set GEMINI_API_KEY in your environment before running generate.mjs");
}

function getMonthDayKey(date = new Date()) {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return { month, mmdd: `${month}-${day}` };
}

const planPath = path.join(process.cwd(), "ai-devotional", "reading-plan.json");
let plannedEntry = null;
if (fs.existsSync(planPath)) {
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
  const { month, mmdd } = getMonthDayKey();
  plannedEntry = plan.dates?.[mmdd] || plan.months?.[month] || null;
}

const themeArg = process.argv.slice(2).join(" ").trim();
const theme =
  themeArg ||
  plannedEntry?.topic ||
  "carrying quiet exhaustion while still trying to pray";

const targetScripture = plannedEntry?.scripture || "";

const personaPath = path.join(process.cwd(), "ai-devotional", "persona.json");
const persona = JSON.parse(fs.readFileSync(personaPath, "utf8"));

const avoidList = Array.isArray(persona.avoid) ? persona.avoid.join(", ") : "";
const structureList = Array.isArray(persona.structure) ? persona.structure.join(" -> ") : "";

const systemInstruction = [
  `You are ${persona.name}, ${persona.role}.`,
  `Tone: ${persona.voice}.`,
  "Write original reflections focused on Christlike character, patience, and practical daily faith.",
  avoidList ? `Never use: ${avoidList}.` : "",
  structureList ? `Follow this section order: ${structureList}.` : ""
]
  .filter(Boolean)
  .join(" ");

const fallbackSystemInstruction = [
  `You are ${persona.name}, ${persona.role}.`,
  `Tone: ${persona.voice}.`,
  "Write completely original prose in your own words. Summarize scripture ideas instead of quoting verses verbatim.",
  avoidList ? `Never use: ${avoidList}.` : "",
  structureList ? `Follow this section order: ${structureList}.` : ""
]
  .filter(Boolean)
  .join(" ");

const scriptureHint = targetScripture
  ? ` Anchor around the themes of ${targetScripture}.`
  : "";

const endpoint =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";

async function requestDevotional(promptText, temperature, sysInstruction) {
  const payload = JSON.stringify({
    systemInstruction: {
      parts: [{ text: sysInstruction }]
    },
    contents: [
      {
        parts: [{ text: promptText }]
      }
    ],
    generationConfig: {
      responseMimeType: "application/json",
      temperature,
      maxOutputTokens: 2048
    }
  });

  let response;
  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: payload
    });

    if (response.ok) break;

    const retryable = response.status === 503 || response.status === 429 || response.status >= 500;
    if (!retryable || attempt === maxAttempts) {
      const errText = await response.text();
      throw new Error(`Gemini API error ${response.status}: ${errText}`);
    }

    const delayMs = attempt * 2500;
    console.warn(`Gemini returned ${response.status} on attempt ${attempt}; retrying in ${delayMs}ms...`);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  const data = await response.json();
  const candidate = data.candidates?.[0];
  const raw = candidate?.content?.parts
    ?.map((p) => p?.text || "")
    .join("")
    .trim();

  return { data, candidate, raw };
}

const basePrompt = `Write one devotional entry about this real-life struggle: ${theme}.${scriptureHint} In scriptureText, put a brief 1-sentence summary or short quote from a public-domain Bible translation. Return JSON with keys title, scriptureReference, scriptureText, openingScene, reflection, prayer.`;
const fallbackPrompt = `Write one original devotional entry about "${theme}".${scriptureHint} Do not quote any book or Bible translation verbatim; in scriptureText, write a 1-sentence original paraphrase of the passage's message. Return JSON with keys title, scriptureReference, scriptureText, openingScene, reflection, prayer.`;
const thirdPassPrompt = `Write a short, original personal journal entry about "${theme}" written from lived experience. Keep scriptureReference brief (book and chapter:verse only) and summarize the core encouragement in your own words inside scriptureText. Return JSON with keys title, scriptureReference, scriptureText, openingScene, reflection, prayer.`;

const passes = [
  { label: "primary", prompt: basePrompt, temp: 0.85, sys: systemInstruction },
  { label: "recitation-fallback-1", prompt: fallbackPrompt, temp: 0.95, sys: fallbackSystemInstruction },
  { label: "recitation-fallback-2", prompt: thirdPassPrompt, temp: 1.0, sys: fallbackSystemInstruction }
];

let data;
let candidate;
let raw = "";

for (let i = 0; i < passes.length; i++) {
  const pass = passes[i];
  const res = await requestDevotional(pass.prompt, pass.temp, pass.sys);
  data = res.data;
  candidate = res.candidate;
  raw = res.raw;

  if (raw && candidate?.finishReason !== "RECITATION") {
    console.log(`Generated devotional on pass: ${pass.label}`);
    break;
  }

  if (i < passes.length - 1) {
    console.warn(
      `Pass "${pass.label}" ended with finishReason=${candidate?.finishReason ?? "unknown"} and parts=${candidate?.content?.parts?.length ?? 0}; trying next pass...`
    );
  }
}

if (!raw) {
  console.error(
    "Gemini response metadata:",
    JSON.stringify({
      promptFeedback: data.promptFeedback ?? null,
      finishReason: candidate?.finishReason ?? null,
      partsCount: candidate?.content?.parts?.length ?? 0
    })
  );
  throw new Error(`Empty response from Gemini (finishReason: ${candidate?.finishReason ?? "unknown"})`);
}

const cleaned = raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleaned);

if (!parsed?.title || !parsed?.reflection || !parsed?.prayer) {
  throw new Error("Parsed Gemini JSON is missing required devotional fields");
}

const output = {
  persona: persona.name,
  theme,
  plannedScripture: targetScripture || null,
  generatedAt: new Date().toISOString(),
  ...parsed
};

const outPath = path.join(process.cwd(), "ai-devotional", "sample-output.json");
fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
console.log(`Saved ${outPath}`);

const historyPath = path.join(process.cwd(), "ai-devotional", "history.json");
let history = [];
if (fs.existsSync(historyPath)) {
  try {
    const existing = JSON.parse(fs.readFileSync(historyPath, "utf8"));
    if (Array.isArray(existing)) history = existing;
  } catch {
    history = [];
  }
}

const entryDate = output.generatedAt.slice(0, 10);
history = history.filter((item) => (item.generatedAt || "").slice(0, 10) !== entryDate);
history.unshift(output);
history = history.slice(0, 90);

fs.writeFileSync(historyPath, JSON.stringify(history, null, 2));
console.log(`Updated ${historyPath} (${history.length} entries)`);

const archiveDir = path.join(process.cwd(), "ai-devotional", "archive");
fs.mkdirSync(archiveDir, { recursive: true });

const year = entryDate.slice(0, 4);
const mdPath = path.join(archiveDir, `${year}-devotional.md`);

const section = [
  `## ${entryDate} – ${output.title}`,
  "",
  output.scriptureReference
    ? `Scripture: ${output.scriptureReference}${output.scriptureText ? ` — "${output.scriptureText}"` : ""}`
    : "",
  output.openingScene ? output.openingScene : "",
  output.reflection ? output.reflection : "",
  output.prayer ? output.prayer : "",
  ""
]
  .filter((line) => line !== "")
  .join("\n\n");

const header = `# ${year} Daily Devotional\n\n`;
let existingMd = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, "utf8") : header;
if (!existingMd.startsWith("# ")) {
  existingMd = header + existingMd.replace(/^\n+/, "");
}

const headingPattern = new RegExp(
  `## ${entryDate} [\\s\\S]*?(?=\\n## \\d{4}-\\d{2}-\\d{2} |$)`,
  "m"
);

const updatedMd = headingPattern.test(existingMd)
  ? existingMd.replace(headingPattern, section.trimEnd())
  : `${existingMd.trimEnd()}\n\n${section.trimEnd()}\n`;

fs.writeFileSync(mdPath, updatedMd, "utf8");
console.log(`Updated ${mdPath}`);
```[cite: 346]
