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

    // Primary + Automatic Free-Tier Fallback Models
    const models = [
      "gemini-3-flash-preview",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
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
        maxOutputTokens: body.maxOutputTokens || 4096,
      },
    };

    let lastError = "AI सर्वर से संपर्क नहीं हो सका।";

    for (const model of models) {
      for (const apiKey of keys) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestPayload),
        });

        const data = await response.json();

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

        // High demand या मॉडल व्यस्त होने पर तुरंत अगले बैकअप मॉडल पर स्विच करें
        if (
          response.status === 503 ||
          response.status === 500 ||
          response.status === 404 ||
          lastError.toLowerCase().includes("high demand") ||
          lastError.toLowerCase().includes("overloaded")
        ) {
          break;
        }
        // यदि कोटा (429) भरा हो तो अगली API Key आज़माएं
      }
    }

    return {
      statusCode: 503,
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
