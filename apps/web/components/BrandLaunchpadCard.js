"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  ExternalLink,
  Rocket,
} from "lucide-react";
import { apiFetch } from "../lib/apiClient";

export default function BrandLaunchpadCard({ setActive }) {
  const [data, setData] = useState(null);
  const [collapsed, setCollapsed] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const loadProgress = useCallback(async () => {
    try {
      const res = await apiFetch("/api/v1/workspaces/onboarding", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      setData(json);
      if (json.isComplete) {
        setCollapsed(true);
      }
    } catch {
      // Non-blocking overview helper
    }
  }, []);

  useEffect(() => {
    loadProgress();
  }, [loadProgress]);

  if (!data || dismissed) return null;

  return (
    <section
      className="adminCard"
      style={{
        padding: "18px 20px",
        border: "1px solid #ccd7ff",
        background: "linear-gradient(180deg, #ffffff 0%, #f8faff 100%)",
        display: "grid",
        gap: collapsed ? "0px" : "14px",
        marginBottom: "16px",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <div
            style={{
              width: "38px",
              height: "38px",
              borderRadius: "10px",
              background: "#eef2ff",
              border: "1px solid #ccd7ff",
              display: "grid",
              placeItems: "center",
              color: "#2447c5",
              flexShrink: 0,
            }}
          >
            <Rocket size={18} />
          </div>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <h3 style={{ margin: 0, fontSize: "15.5px", fontWeight: 800, color: "#11141c" }}>
                Brand Launchpad Checklist
              </h3>
              <span
                style={{
                  padding: "2px 9px",
                  borderRadius: "999px",
                  background: "#eef2ff",
                  color: "#1c39a3",
                  fontSize: "11.5px",
                  fontWeight: 700,
                }}
              >
                {data.completedCount}/{data.totalCount} Complete ({data.percentComplete}%)
              </span>
            </div>
            <div style={{ fontSize: "12.5px", color: "#5a6376", marginTop: "2px" }}>
              {data.isComplete
                ? "Your brand storefront, logistics, automation, and retention stack is live."
                : "Complete these 6 steps to take your brand from workspace setup to full automated dispatch."}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          {data.storefrontPath && (
            <a
              href={data.storefrontPath}
              target="_blank"
              rel="noreferrer"
              className="shopifyRowBtn primary"
              style={{ textDecoration: "none" }}
            >
              View Storefront <ExternalLink size={12} />
            </a>
          )}
          <button
            type="button"
            className="shopifyRowBtn"
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? (
              <>
                Expand <ChevronDown size={13} />
              </>
            ) : (
              <>
                Collapse <ChevronUp size={13} />
              </>
            )}
          </button>
          {data.isComplete && (
            <button
              type="button"
              className="shopifyRowBtn"
              onClick={() => setDismissed(true)}
            >
              Hide
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      {!collapsed && (
        <>
          <div
            style={{
              height: "7px",
              width: "100%",
              background: "#e5e8f0",
              borderRadius: "999px",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                height: "100%",
                width: `${data.percentComplete}%`,
                background: "#2447c5",
                borderRadius: "999px",
                transition: "width 0.3s ease",
              }}
            />
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
              gap: "10px",
            }}
          >
            {(data.steps || []).map((step) => (
              <div
                key={step.id}
                style={{
                  padding: "12px 14px",
                  borderRadius: "10px",
                  border: step.completed ? "1px solid #ccd7ff" : "1px solid #e5e8f0",
                  background: step.completed ? "#f4f6fb" : "#ffffff",
                  display: "grid",
                  gap: "6px",
                  alignContent: "space-between",
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
                  {step.completed ? (
                    <CheckCircle2 size={16} color="#2447c5" style={{ marginTop: "2px", flexShrink: 0 }} />
                  ) : (
                    <Circle size={16} color="#8a94a6" style={{ marginTop: "2px", flexShrink: 0 }} />
                  )}
                  <div>
                    <div
                      style={{
                        fontSize: "13px",
                        fontWeight: 700,
                        color: step.completed ? "#2d3444" : "#11141c",
                        textDecoration: step.completed ? "line-through" : "none",
                      }}
                    >
                      {step.title}
                    </div>
                    <div style={{ fontSize: "12px", color: "#5a6376", marginTop: "2px", lineHeight: 1.4 }}>
                      {step.description}
                    </div>
                  </div>
                </div>
                {!step.completed && (
                  <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
                    <button
                      type="button"
                      className="shopifyRowBtn primary"
                      style={{ fontSize: "12px", padding: "4px 10px" }}
                      onClick={() => setActive && setActive(step.targetSection)}
                    >
                      Open {step.targetSection} <ArrowRight size={12} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
