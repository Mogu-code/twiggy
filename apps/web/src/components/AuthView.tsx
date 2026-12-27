"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { TwiggyMark } from "@/components/TwiggyMark";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
const ALLERGENS = [
  "peanut",
  "tree_nut",
  "dairy",
  "gluten",
  "soy",
  "egg",
  "shellfish",
];

type Mode = "eval" | "login" | "signup";

export function AuthView() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("eval");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState<(typeof DIETS)[number]>("veg");
  const [allergens, setAllergens] = useState<string[]>(["peanut"]);
  const [budget, setBudget] = useState("500");
  const [address, setAddress] = useState("MG Road, Bengaluru");

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const parsedBudget = budget.trim() ? Number(budget) : null;
      let endpoint = "/api/session/eval";
      let payload: Record<string, unknown> = {
        diet,
        allergens,
        city,
        budget:
          parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0
            ? Math.round(parsedBudget)
            : null,
      };

      if (mode === "login") {
        endpoint = "/api/session/login";
        payload = { email, password };
      } else if (mode === "signup") {
        endpoint = "/api/session/signup";
        payload = {
          email,
          password,
          diet,
          allergens,
          city,
          address,
          budget:
            parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0
              ? Math.round(parsedBudget)
              : null,
        };
      }

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || "Authentication failed.");
        return;
      }

      router.refresh();
    } catch {
      setError("Network error. Check that the commerce server is reachable.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <div className="bg-deco">
        <div className="bg-ring one" />
        <div className="bg-ring two" />
        <div className="bg-dot one" />
        <div className="bg-dot two" />
      </div>

      <main className="auth-page">
        <div className="auth-shell">
          <div className="auth-hero">
            <div className="hero-eyebrow">
              <TwiggyMark size={15} /> Hinglish &amp; English
            </div>
            <h1 className="hero-title">
              TWIGGY
              <span className="grad">GENIE</span>
            </h1>
            <p className="hero-copy">
              Order food by chatting — with real allergen checks, diet filters,
              budget guardrails, live order tracking, and no surprise checkouts.
            </p>
            <div className="hero-pills">
              <span className="hero-chip">6 cities</span>
              <span className="hero-chip">Allergen safe</span>
              <span className="hero-chip">Preview before order</span>
              <span className="hero-chip">Live tracking</span>
            </div>
          </div>

          <div className="auth-card">
            <div className="auth-card-tag">
              <span className="tag-dots">
                <span className="tag-dot mint" />
                <span className="tag-dot butter" />
                <span className="tag-dot pink" />
              </span>
              {mode === "eval"
                ? "Quick Demo"
                : mode === "login"
                  ? "Welcome Back"
                  : "New Account"}
            </div>

            <div className="tabs">
              <button
                type="button"
                className={`tab-btn ${mode === "eval" ? "active" : ""}`}
                onClick={() => setMode("eval")}
              >
                Quick Demo
              </button>
              <button
                type="button"
                className={`tab-btn ${mode === "login" ? "active" : ""}`}
                onClick={() => setMode("login")}
              >
                Sign In
              </button>
              <button
                type="button"
                className={`tab-btn ${mode === "signup" ? "active" : ""}`}
                onClick={() => setMode("signup")}
              >
                Sign Up
              </button>
            </div>

            {error && <div className="error-banner">{error}</div>}

            <form onSubmit={handleSubmit}>
              {(mode === "login" || mode === "signup") && (
                <>
                  <div className="field">
                    <label>Email</label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                    />
                  </div>
                  <div className="field">
                    <label>Password</label>
                    <input
                      type="password"
                      required
                      minLength={mode === "signup" ? 8 : 1}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                    />
                  </div>
                </>
              )}

              {mode !== "login" && (
                <>
                  <div className="grid-2">
                    <div className="field">
                      <label>City</label>
                      <select
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                      >
                        {CITIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Diet</label>
                      <select
                        value={diet}
                        onChange={(e) =>
                          setDiet(e.target.value as (typeof DIETS)[number])
                        }
                      >
                        {DIETS.map((d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {mode === "signup" && (
                    <div className="field">
                      <label>Delivery Address</label>
                      <input
                        type="text"
                        required
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder="Street, Area, City"
                      />
                    </div>
                  )}

                  <div className="field">
                    <label>Budget per order (₹, optional)</label>
                    <input
                      type="number"
                      min={1}
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      placeholder="e.g. 500"
                    />
                  </div>

                  <div className="field">
                    <label>Allergens to block</label>
                    <div className="chip-group">
                      {ALLERGENS.map((item) => (
                        <button
                          type="button"
                          key={item}
                          className={`chip ${allergens.includes(item) ? "selected" : ""}`}
                          onClick={() => toggleAllergen(item)}
                        >
                          {item}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              <button type="submit" className="primary-btn" disabled={loading}>
                {loading
                  ? "Starting..."
                  : mode === "eval"
                    ? "Start Ordering"
                    : mode === "login"
                      ? "Sign In"
                      : "Create Account"}
              </button>
            </form>
          </div>
        </div>
      </main>
    </>
  );
}
