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
  `Use public-domain Scripture from ${persona.bible_translation}.`,
  "Align the spiritual focus with Christlike character themes inspired by To Be Like Jesus without quoting copyrighted book passages.",
  avoidList ? `Never use: ${avoidList}.` : "",
  structureList ? `Follow this section order: ${structureList}.` : ""
]
  .filter(Boolean)
  .join(" ");

const fallbackSystemInstruction = [
  `You are ${persona.name}, ${persona.role}.`,
  `Tone: ${persona.voice}.`,
  avoidList ? `Never use: ${avoidList}.` : "",
  structureList ? `Follow this section order: ${structureList}.` : ""
]
  .filter(Boolean)
  .join(" ");

const scriptureHint = targetScripture
  ? ` Anchor around ${targetScripture} unless a closer public-domain passage fits better.`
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

const basePrompt = `Write one devotional entry about this real-life struggle: ${theme}.${scriptureHint} Return JSON with keys title, scriptureReference, scriptureText, openingScene, reflection, prayer.`;
const fallbackPrompt = `${basePrompt} Keep scriptureText to a short paraphrase or one brief sentence, and write openingScene and reflection in fresh, original wording without reproducing copyrighted devotionals.`;

let { data, candidate, raw } = await requestDevotional(basePrompt, 0.8, systemInstruction);

if (candidate?.finishReason === "RECITATION") {
  console.warn("Gemini hit RECITATION; retrying with fallback system instruction and prompt...");
  ({ data, candidate, raw } = await requestDevotional(fallbackPrompt, 0.4, fallbackSystemInstruction));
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
