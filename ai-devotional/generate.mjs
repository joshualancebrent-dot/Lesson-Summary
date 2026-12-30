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

const scriptureHint = targetScripture
  ? ` Anchor around ${targetScripture} unless a closer public-domain passage fits better.`
  : "";

const response = await fetch(
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }]
      },
      contents: [
        {
          parts: [
            {
              text: `Write one devotional entry about this real-life struggle: ${theme}.${scriptureHint} Return JSON with keys title, scriptureReference, scriptureText, openingScene, reflection, prayer.`
            }
          ]
        }
      ],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.8,
        maxOutputTokens: 2048
      }
    })
  }
);

if (!response.ok) {
  const errText = await response.text();
  throw new Error(`Gemini API error ${response.status}: ${errText}`);
}

const data = await response.json();
const candidate = data.candidates?.[0];
const raw = candidate?.content?.parts
  ?.map((p) => p?.text || "")
  .join("")
  .trim();

if (!raw) {
  console.error(
    "Gemini response metadata:",
    JSON.stringify({
      promptFeedback: data.promptFeedback ?? null,
      finishReason: candidate?.finishReason ?? null,
      partsCount: candidate?.content?.parts?.length ?? 0
    })
  );
  throw new Error("Empty response from Gemini");
}

const cleaned = raw.replace(/^```json\s*|\s*```$/g, "").trim();
const parsed = JSON.parse(cleaned);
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
const endpoint =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";

const payload = JSON.stringify({
  systemInstruction: {
    parts: [{ text: systemInstruction }]
  },
  contents: [
    {
      parts: [
        {
          text: `Write one devotional entry about this real-life struggle: ${theme}.${scriptureHint} Return JSON with keys title, scriptureReference, scriptureText, openingScene, reflection, prayer.`
        }
      ]
    }
  ],
  generationConfig: {
    responseMimeType: "application/json",
    temperature: 0.8,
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
