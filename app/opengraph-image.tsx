import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const alt = "GuardRails by Abscissa — VS Code extension security";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Brand palette: cool ink, blue signal, pale blue accent.
const INK = "#142c3d";
const MUTED = "#465d6c";
const SIGNAL = "#26699e";
const ACCENT = "#e4f1fb";

export default async function Image() {
  const logo = await readFile(join(process.cwd(), "public/logo-transparent.png"));

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "#ffffff",
          color: INK,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center" }}>
            <img
              src={`data:image/png;base64,${logo.toString("base64")}`}
              width={56}
              height={58}
              alt=""
            />
            <div
              style={{
                display: "flex",
                fontSize: 36,
                fontWeight: 700,
                marginLeft: 20,
              }}
            >
              GuardRails by Abscissa
            </div>
          </div>
          <div style={{ display: "flex", fontSize: 28, color: MUTED }}>
            abscissa.dev
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column" }}>
          <div
            style={{
              display: "flex",
              fontSize: 68,
              fontWeight: 700,
              lineHeight: 1.18,
              letterSpacing: -1.5,
            }}
          >
            Review VS Code extensions
          </div>
          <div
            style={{
              display: "flex",
              fontSize: 68,
              fontWeight: 700,
              lineHeight: 1.18,
              letterSpacing: -1.5,
              color: SIGNAL,
            }}
          >
            before they run.
          </div>
          <div
            style={{
              display: "flex",
              fontSize: 31,
              color: MUTED,
              marginTop: 26,
            }}
          >
            Inspect exact releases. Compare changes. Record team decisions.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 18,
            }}
          >
            <div
              style={{
                display: "flex",
                padding: "14px 30px",
                background: INK,
                borderRadius: 999,
                fontSize: 27,
                color: "#ffffff",
              }}
            >
              VS Code extension security
            </div>
            <div
              style={{
                display: "flex",
                width: 34,
                height: 34,
                borderRadius: 10,
                background: ACCENT,
              }}
            />
            <div
              style={{
                display: "flex",
                width: 34,
                height: 34,
                borderRadius: 10,
                background: SIGNAL,
              }}
            />
          </div>
          <div style={{ display: "flex", fontSize: 27, color: MUTED }}>
            abscissa.dev
          </div>
        </div>
      </div>
    ),
    { ...size }
  );
}
