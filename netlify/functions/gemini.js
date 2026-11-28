exports.handler = async function (event) {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method Not Allowed" }),
    };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const promptText =
      body.promptText ||
      body.contents?.[0]?.parts?.find((p) => p.text)?.text ||
      "";
    const imageBase64 =
      body.imageBase64 ||
      body.contents?.[0]?.parts?.find((p) => p.inlineData)?.inlineData?.data ||
      null;
    const mimeType = body.mimeType || "image/jpeg";

    if (!promptText && !imageBase64) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "Missing promptText" }),
      };
    }

    const keys = [
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_API_KEY_2,
      process.env.GEMINI_API_KEY_3,
    ].filter(Boolean);

    if (keys.length === 0) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({
          error: "Netlify में GEMINI_API_KEY सेट नहीं है।",
        }),
      };
    }

    // Valid, fast free-tier models with automatic fallback
    const models = [
      "gemini-3-flash-preview",
      "gemini-2.5-flash",
      "gemini-2.0-flash",
    ];

    const parts = [];
    if (promptText) parts.push({ text: promptText });
    if (imageBase64) {
      parts.push({
        inlineData: {
          mimeType,
          data: imageBase64,
        },
      });
    }

    const requestPayload = {
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: typeof body.temperature === "number" ? body.temperature : 0.25,
        maxOutputTokens: body.maxOutputTokens || 3500,
      },
    };

    let lastError = "AI सर्वर से संपर्क नहीं हो सका।";

    for (const model of models) {
      for (const apiKey of keys) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

        // 8.2s per-request guard so Netlify's 10s hard limit never kills the response silently
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8200);

        try {
          const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(requestPayload),
            signal: controller.signal,
          });
          clearTimeout(timer);

          const rawText = await response.text();
          let data = {};
          try {
            data = JSON.parse(rawText);
          } catch (_) {
            data = { error: { message: rawText.slice(0, 200) } };
          }

          if (response.ok && data.candidates?.[0]?.content?.parts) {
            const text = data.candidates[0].content.parts
              .map((p) => p.text || "")
              .join("");

            return {
              statusCode: 200,
              headers,
              body: JSON.stringify({
                text,
                model,
                candidates: data.candidates,
              }),
            };
          }

          lastError =
            data.error?.message || `HTTP ${response.status} (${model})`;

          // If model is busy/unavailable, switch immediately to next backup model
          if (
            response.status === 503 ||
            response.status === 500 ||
            response.status === 404 ||
            lastError.toLowerCase().includes("high demand") ||
            lastError.toLowerCase().includes("overloaded")
          ) {
            break;
          }
        } catch (fetchErr) {
          clearTimeout(timer);
          lastError =
            fetchErr.name === "AbortError"
              ? `मॉडल (${model}) को जवाब देने में 8 सेकंड से अधिक समय लगा—कृपया पुनः प्रयास करें।`
              : fetchErr.message;
          break;
        }
      }
    }

    return {
      statusCode: 502,
      headers,
      body: JSON.stringify({ error: lastError }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || "Internal Server Error" }),
    };
  }
};
