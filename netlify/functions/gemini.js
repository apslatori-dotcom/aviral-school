exports.handler = async function (event) {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  // Supports primary GEMINI_API_KEY plus optional backup keys (GEMINI_API_KEY_2, GEMINI_API_KEY_3)
  const rawKeys = [
    process.env.GEMINI_API_KEY || "",
    process.env.GEMINI_API_KEY_2 || "",
    process.env.GEMINI_API_KEY_3 || ""
  ].join(",");

  const apiKeys = rawKeys
    .split(",")
    .map((k) => k.replace(/\s+/g, ""))
    .filter((k) => k.length >= 20);

  if (apiKeys.length === 0) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "Netlify में GEMINI_API_KEY सेट नहीं है। Site configuration -> Environment variables में जाकर GEMINI_API_KEY जोड़ें और साइट को दोबारा Deploy करें।"
      })
    };
  }

  let payload;
  try {
    payload = JSON.parse(event.body || "{}");
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Invalid JSON body" }) };
  }

  const { promptText, base64Image, expectJson, preferredModel } = payload;
  if (!promptText) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing promptText" }) };
  }

  const parts = [{ text: promptText }];
  if (base64Image) {
    parts.push({ inlineData: { mimeType: "image/jpeg", data: base64Image } });
  }

  const defaults = [
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash-lite",
    "gemini-2.0-flash",
    "gemini-2.5-flash",
    "gemini-3-flash-preview",
    "gemini-flash-latest"
  ];

  const models = preferredModel && defaults.includes(preferredModel)
    ? [preferredModel, ...defaults.filter((m) => m !== preferredModel)]
    : defaults;

  let lastError = "Gemini API connection failed";
  const startTime = Date.now();

  for (const apiKey of apiKeys) {
    for (const model of models) {
      if (Date.now() - startTime > 8200) break;

      const genConfig = { temperature: 0.15 };
      if (expectJson) genConfig.responseMimeType = "application/json";
      if (model.includes("2.5")) genConfig.thinkingConfig = { thinkingBudget: 0 };
      if (model.includes("3")) genConfig.thinkingConfig = { thinkingLevel: "minimal" };

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(7200),
          body: JSON.stringify({ contents: [{ parts }], generationConfig: genConfig })
        });

        const data = await response.json();

        if (!response.ok) {
          const errMsg = data?.error?.message || `HTTP ${response.status}`;
          lastError = errMsg;
          if (
            response.status === 429 ||
            errMsg.toLowerCase().includes("quota") ||
            errMsg.toLowerCase().includes("rate") ||
            response.status === 404 ||
            response.status === 400
          ) {
            continue;
          }
          break;
        }

        const respParts = data?.candidates?.[0]?.content?.parts || [];
        const finalText = respParts
          .filter((p) => !p.thought && typeof p.text === "string")
          .map((p) => p.text)
          .join("\n")
          .trim();

        if (!finalText) {
          lastError = "Empty AI response";
          continue;
        }

        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({ text: finalText, model })
        };
      } catch (err) {
        lastError = err.name === "TimeoutError" ? "AI request timed out" : err.message;
      }
    }
  }

  return {
    statusCode: 502,
    headers,
    body: JSON.stringify({ error: lastError })
  };
};