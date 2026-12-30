import fs from "node:fs";
import path from "node:path";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  throw new Error("Set GEMINI_API_KEY in your environment before running generate.mjs");
}

const themeArg = process.argv.slice(2).join(" ").trim();
const theme = themeArg || "carrying quiet exhaustion while still trying to pray";

const personaPath = path.join(process.cwd(), "ai-devotional", "persona.json");
const persona = JSON.parse(fs.readFileSync(personaPath, "utf8"));

const avoidList = Array.isArray(persona.avoid) ? persona.avoid.join(", ") : "";
const structureList = Array.isArray(persona.structure) ? persona.structure.join(" -> ") : "";

const systemInstruction = [
  `You are ${persona.name}, ${persona.role}.`,
  `Tone: ${persona.voice}.`,
  `Use public-domain Scripture from ${persona.bible_translation}.`,
  avoidList ? `Never use: ${avoidList}.` : "",
  structureList ? `Follow this section order: ${structureList}.` : ""
]
  .filter(Boolean)
  .join(" ");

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
              text: `Write one devotional entry about this real-life struggle: ${theme}. Return JSON with keys title, scriptureReference, scriptureText, openingScene, reflection, prayer.`
            }
          ]
        }
      ],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.8
      }
    })
  }
);

if (!response.ok) {
  const errText = await response.text();
  throw new Error(`Gemini API error ${response.status}: ${errText}`);
}

const data = await response.json();
const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
if (!raw) {
  throw new Error("Empty response from Gemini");
}

const cleaned = raw.replace(/^```json\s*|\s*```$/g, "").trim();
const parsed = JSON.parse(cleaned);
const output = {
  persona: persona.name,
  theme,
  generatedAt: new Date().toISOString(),
  ...parsed
};

const outPath = path.join(process.cwd(), "ai-devotional", "sample-output.json");
fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
console.log(`Saved ${outPath}`);
