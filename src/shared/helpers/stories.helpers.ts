const API_URL = import.meta.env.PUBLIC_STORIES_API_URL || "http://localhost:8787";
const API_KEY = import.meta.env.PUBLIC_STORIES_API_KEY;
const getPublicHeaders = () => ({
  "Content-Type": "application/json",
  "x-api-key": API_KEY,
});

const getAdminHeaders = (token?: string) => {
  if (!token) {
    throw new Error("Admin token is required");
  }
  return {
    "Content-Type": "application/json",
    "X-API-Key": API_KEY,
    "Authorization": `Bearer ${token}`,
  };
};

async function apiFetch(path: string, options: RequestInit) {
  try {
    const response = await fetch(`${API_URL}${path}`, options);
    const data = await response.json();
    if (!response.ok) {
      return { success: false, error: data.error };
    }
    return data;
  } catch (error) {
    return { success: false, error: "Failed to fetch data" };
  }
}

function getWebSocketUrl(path: string) {
  const url = new URL(path, API_URL);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (API_KEY) {
    url.searchParams.set("apiKey", API_KEY);
  }
  return url.toString();
}

export { apiFetch, getPublicHeaders, getAdminHeaders, getWebSocketUrl };
