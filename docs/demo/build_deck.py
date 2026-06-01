"""Generate the OTel + Helix AIOps Customer Demo presentation.

Produces docs/demo/OTel-Helix-Customer-Demo.pptx — a self-contained PPT that
outlines the scenarios, narrative script, and product value proposition.
Re-run any time to regenerate.
"""

from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN
from pptx.util import Emu, Inches, Pt

# Brand Design Palette
DARK_BG = RGBColor(0x0B, 0x0F, 0x19)       # Deep obsidian blue
DARK_PANEL = RGBColor(0x16, 0x1F, 0x30)    # Elevated slate panel card
OTEL_ORANGE = RGBColor(0xF8, 0x6A, 0x22)   # OTel Brand Orange
HELIX_CYAN = RGBColor(0x00, 0xA2, 0xE8)    # Helix/BMC Cyan Blue
INK = RGBColor(0xF3, 0xF4, 0xF6)           # Premium off-white text
SUBTLE = RGBColor(0x9C, 0xA3, 0xAF)        # Gray secondary text
MINT = RGBColor(0x10, 0xB9, 0x81)          # Success / metric green
GRID = RGBColor(0x2D, 0x37, 0x48)          # Border/grid line

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
OUT_PATH = REPO_ROOT / "docs" / "demo" / "OTel-Helix-Customer-Demo.pptx"

prs = Presentation()
prs.slide_width = Inches(13.333)
prs.slide_height = Inches(7.5)

BLANK = prs.slide_layouts[6]


def add_bg(slide, color=DARK_BG):
    bg = slide.shapes.add_shape(
        MSO_SHAPE.RECTANGLE, 0, 0, prs.slide_width, prs.slide_height
    )
    bg.fill.solid()
    bg.fill.fore_color.rgb = color
    bg.line.fill.background()
    bg.shadow.inherit = False
    
    # send background to back
    spTree = bg._element.getparent()
    spTree.remove(bg._element)
    spTree.insert(2, bg._element)
    return bg


def add_text(slide, text, left, top, width, height, *, size=18, bold=False,
             color=INK, align=PP_ALIGN.LEFT, font="Calibri"):
    box = slide.shapes.add_textbox(left, top, width, height)
    tf = box.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = align
    run = p.add_run()
    run.text = text
    run.font.name = font
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = color
    return box


def add_bullets(slide, items, left, top, width, height, *, size=16, color=INK):
    box = slide.shapes.add_textbox(left, top, width, height)
    tf = box.text_frame
    tf.word_wrap = True
    for i, item in enumerate(items):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = PP_ALIGN.LEFT
        p.space_after = Pt(6)
        run = p.add_run()
        run.text = "• " + item
        run.font.name = "Calibri"
        run.font.size = Pt(size)
        run.font.color.rgb = color
    return box


def add_accent_bar(slide, left, top, width, height, color=OTEL_ORANGE):
    bar = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, left, top, width, height)
    bar.fill.solid()
    bar.fill.fore_color.rgb = color
    bar.line.fill.background()
    return bar


def add_panel(slide, left, top, width, height, *, color=DARK_PANEL,
              border=GRID):
    panel = slide.shapes.add_shape(
        MSO_SHAPE.ROUNDED_RECTANGLE, left, top, width, height
    )
    panel.adjustments[0] = 0.05
    panel.fill.solid()
    panel.fill.fore_color.rgb = color
    panel.line.color.rgb = border
    panel.line.width = Pt(0.75)
    return panel


def add_step(slide, n, title, body, left, top, width=Inches(3.6),
             height=Inches(3.6), num_color=OTEL_ORANGE):
    add_panel(slide, left, top, width, height)
    # Step Number
    add_text(
        slide, str(n), left + Inches(0.2), top + Inches(0.15),
        Inches(1.0), Inches(0.6), size=28, bold=True, color=num_color,
    )
    # Title
    add_text(
        slide, title, left + Inches(0.2), top + Inches(0.75),
        width - Inches(0.4), Inches(0.6), size=16, bold=True, color=INK,
    )
    # Body
    add_text(
        slide, body, left + Inches(0.2), top + Inches(1.35),
        width - Inches(0.4), height - Inches(1.5), size=12, color=SUBTLE,
    )


def add_footer(slide, number_str):
    add_text(
        slide, "OTel + Helix AIOps Customer Demo", Inches(0.7), Inches(7.05), Inches(7), Inches(0.3),
        size=9, color=SUBTLE,
    )
    add_text(
        slide, number_str, Inches(11.0), Inches(7.05),
        Inches(1.63), Inches(0.3), size=9, color=SUBTLE, align=PP_ALIGN.RIGHT,
    )


# -------------------------------------------------------------- 1. Title Slide
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, 0, Inches(3.4), prs.slide_width, Inches(0.06), color=OTEL_ORANGE)
add_accent_bar(s, 0, Inches(3.46), prs.slide_width, Inches(0.02), color=HELIX_CYAN)

add_text(
    s, "From OpenTelemetry to Operational Insight",
    Inches(0.7), Inches(2.2), Inches(12), Inches(1),
    size=38, bold=True, color=INK,
)
add_text(
    s, "A live demo of standards-based observability landing in Helix AIOps",
    Inches(0.7), Inches(3.6), Inches(12), Inches(0.8),
    size=18, color=SUBTLE,
)
add_text(
    s, "Interactive Scenarios & Unified Architecture",
    Inches(0.7), Inches(4.5), Inches(12), Inches(0.5),
    size=14, color=HELIX_CYAN, bold=True,
)
add_footer(s, "1 / 10")


# -------------------------------------------------------------- 2. The Problem
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "The Problem", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

# Left panel - Chaos
add_panel(s, Inches(0.7), Inches(1.8), Inches(5.7), Inches(4.5))
add_text(s, "Today: Dashboard & Agent Chaos", Inches(0.9), Inches(2.0), Inches(5.3), Inches(0.5), size=18, bold=True, color=OTEL_ORANGE)
add_bullets(s, [
    "Three distinct signals (traces, metrics, logs) managed by three separate vendors.",
    "Developers must learn and maintain proprietary SDKs for every new app.",
    "Every new capability requires installing and configuring a different custom agent.",
    "Incident response is heavily siloed; the on-call engineer has the wrong dashboard open.",
    "Massive telemetry cost overlaps with redundant pipeline architectures."
], Inches(0.9), Inches(2.6), Inches(5.3), Inches(3.5), size=13, color=INK)

# Right panel - Solution
add_panel(s, Inches(6.9), Inches(1.8), Inches(5.7), Inches(4.5))
add_text(s, "What You Actually Need", Inches(7.1), Inches(2.0), Inches(5.3), Inches(0.5), size=18, bold=True, color=HELIX_CYAN)
add_bullets(s, [
    "One unified pipeline gathering logs, metrics, and traces at the source.",
    "Standards-based OpenTelemetry SDKs with zero vendor lock-in.",
    "A single gateway agent (OTel Collector) to receive, enrich, and dispatch signals.",
    "AIOps correlation layer that matches traces to logs automatically by trace_id.",
    "Proactive anomaly detection pointing developers straight to the root cause."
], Inches(7.1), Inches(2.6), Inches(5.3), Inches(3.5), size=13, color=INK)

add_footer(s, "2 / 10")


# ------------------------------------------------------- 3. Architecture Flow
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "The OTel + Helix AIOps Architecture", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

# Three panels representing left-to-right flow
def draw_pane(slide, x, title, subtitle, bullets, fill_cyan=False):
    border_color = HELIX_CYAN if fill_cyan else GRID
    bg_color = DARK_PANEL
    add_panel(slide, x, Inches(1.8), Inches(3.6), Inches(4.5), color=bg_color, border=border_color)
    add_text(slide, title, x + Inches(0.2), Inches(2.0), Inches(3.2), Inches(0.4), size=16, bold=True, color=HELIX_CYAN if fill_cyan else OTEL_ORANGE)
    add_text(slide, subtitle, x + Inches(0.2), Inches(2.4), Inches(3.2), Inches(0.35), size=12, color=SUBTLE)
    add_bullets(slide, bullets, x + Inches(0.2), Inches(2.85), Inches(3.2), Inches(3.3), size=11, color=INK)

draw_pane(s, Inches(0.7), "1. Your Apps", "Instrumentation Layer", [
    "Uses open-source OTel SDKs",
    "Auto-instruments popular frameworks (HTTP, gRPC, DB)",
    "Propagates trace contexts automatically across boundaries",
    "Emits traces, metrics, and logs securely",
    "Zero proprietary vendor libraries in runtime"
])

draw_pane(s, Inches(4.85), "2. OTel Collector", "Integration & Routing", [
    "Serves as the local system sidecar",
    "Receives OTLP over HTTP and gRPC",
    "Applies tail-based sampling filters",
    "Enriches spans with cluster metadata",
    "Forwards cleanly to multiple backends"
], fill_cyan=True)

draw_pane(s, Inches(9.0), "3. Helix AIOps", "Insight & Analysis", [
    "Consumes all signals via OTLP",
    "Auto-builds dynamic system service maps",
    "Tracks anomalies on latency curves",
    "Correlates traces and logs by trace_id",
    "Deduplicates noise into high-fidelity incidents"
])

# Connection arrows in between
def draw_arrow(slide, x1, x2, y):
    a = slide.shapes.add_connector(2, x1, y, x2, y)  # STRAIGHT connector
    a.line.color.rgb = HELIX_CYAN
    a.line.width = Pt(2)
    # Draw arrow head using triangle
    head = slide.shapes.add_shape(
        MSO_SHAPE.RIGHT_TRIANGLE,
        x2 - Inches(0.18), y - Inches(0.09), Inches(0.18), Inches(0.18),
    )
    head.rotation = 90
    head.fill.solid()
    head.fill.fore_color.rgb = HELIX_CYAN
    head.line.fill.background()

draw_arrow(s, Inches(4.4), Inches(4.75), Inches(4.0))
draw_arrow(s, Inches(8.55), Inches(8.9), Inches(4.0))

add_footer(s, "3 / 10")


# ---------------------------------------------------- 4. The Three Signals
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "The Three Signals Ingested by AIOps", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

# Three side-by-side columns
def draw_signal_col(slide, x, title, subtitle, points, color):
    add_panel(slide, x, Inches(1.8), Inches(3.6), Inches(4.5), border=color)
    add_text(slide, title, x + Inches(0.2), Inches(2.0), Inches(3.2), Inches(0.45), size=18, bold=True, color=color)
    add_text(slide, subtitle, x + Inches(0.2), Inches(2.5), Inches(3.2), Inches(0.75), size=13, color=INK, bold=True)
    
    # Bullet points with small fonts
    add_bullets(slide, points, x + Inches(0.2), Inches(3.4), Inches(3.2), Inches(2.7), size=11, color=SUBTLE)

draw_signal_col(s, Inches(0.7), "🔍 Traces", "“Where did the latency bottleneck occur?”", [
    "Provides end-to-end request flow diagram across microservices.",
    "Shows exact timing waterfall breakdowns for DB and HTTP requests.",
    "Captures contextual attributes (e.g. user.tier, session.id, geo.region).",
    "Serves as the topology baseline for service maps."
], OTEL_ORANGE)

draw_signal_col(s, Inches(4.85), "📊 Metrics", "“Is our error rate starting to spike?”", [
    "Gathers critical RED indicators (Rate, Errors, Duration).",
    "Derived dynamically from trace spans or collected natively.",
    "Powers fast, real-time time-series dashboards.",
    "Acts as the core trigger for AIOps anomaly alerts."
], HELIX_CYAN)

draw_signal_col(s, Inches(9.0), "📝 Logs", "“What exactly did the failing request print?”", [
    "Correlated seamlessly to traces using matching trace_ids.",
    "Surfaces actual stack traces and details when a 500 error occurs.",
    "Structured in standard JSON format containing contextual tags.",
    "Helps developers solve bugs quickly without manual correlation."
], MINT)

add_footer(s, "4 / 10")


# ---------------------------------------------------- 5. Demo Setup
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "What You Are About to See in Action", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

# Left Column - Demo Architecture Map
add_panel(s, Inches(0.7), Inches(1.8), Inches(5.7), Inches(3.2))
add_text(s, "Live Demo Pipeline Layout", Inches(0.9), Inches(1.95), Inches(5.3), Inches(0.4), size=16, bold=True, color=OTEL_ORANGE)

# Represent stack text-based
stack_text = (
    " [Traffic Generator UI]  -- Fired Scenarios ->  [HotROD Microservices App]\n"
    "                                                    | (Jaeger Reference SDK)\n"
    "                                                    v\n"
    " [Helix AIOps Ingest]  <-- OTLP Forwarding --  [OTel Collector sidecar]"
)
add_text(s, stack_text, Inches(0.9), Inches(2.45), Inches(5.3), Inches(1.4), size=12, color=INK, font="Consolas")
add_text(s, "Pipeline features zero custom vendor code, powered purely by OpenTelemetry standard protocols.", Inches(0.9), Inches(4.2), Inches(5.3), Inches(0.6), size=11, color=SUBTLE)

# Right Column - Scenarios
add_panel(s, Inches(6.9), Inches(1.8), Inches(5.7), Inches(3.2))
add_text(s, "Four Scripted Scenarios to Run", Inches(7.1), Inches(1.95), Inches(5.3), Inches(0.4), size=16, bold=True, color=HELIX_CYAN)
add_bullets(s, [
    "Act 1: Healthy Baseline — What clean, normal operation looks like.",
    "Act 2: Error Storm — Sending invalid IDs to trigger failed spans.",
    "Act 3: Black Friday — Surfacing thread contention bottlenecks.",
    "Act 4: Cascading Failure — Gradual ramp-up crashing microservices."
], Inches(7.1), Inches(2.45), Inches(5.3), Inches(2.4), size=12, color=INK)

# Lower Panel - Action Note
add_panel(s, Inches(0.7), Inches(5.2), Inches(11.9), Inches(1.5))
add_text(s, "AIOps Incidents & Actionable Troubleshooting", Inches(0.95), Inches(5.3), Inches(11.4), Inches(0.35), size=14, bold=True, color=MINT)
add_text(
    s,
    "Watch as Helix AIOps dynamically aggregates this incoming OTel telemetry. We will drill from high-level "
    "anomaly alerts down to raw waterfall traces and correlated customer service logs to pinpoint issues in real time.",
    Inches(0.95), Inches(5.7), Inches(11.4), Inches(0.85), size=13, color=INK
)

add_footer(s, "5 / 10")


# ---------------------------------------------------- 6. Recap Grid (2x2)
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "Live Demo Scenario Recap", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

def draw_quad(slide, x, y, act_name, title, details, result):
    add_panel(slide, x, y, Inches(5.7), Inches(2.1))
    add_text(slide, act_name, x + Inches(0.2), y + Inches(0.15), Inches(5.3), Inches(0.3), size=11, bold=True, color=OTEL_ORANGE)
    add_text(slide, title, x + Inches(0.2), y + Inches(0.45), Inches(5.3), Inches(0.35), size=14, bold=True, color=INK)
    add_text(slide, details, x + Inches(0.2), y + Inches(0.85), Inches(5.3), Inches(0.6), size=11, color=SUBTLE)
    add_text(slide, "Result: " + result, x + Inches(0.2), y + Inches(1.5), Inches(5.3), Inches(0.4), size=11, bold=True, color=MINT)

# 2x2 Layout
draw_quad(
    s, Inches(0.7), Inches(1.8),
    "ACT 1: HAPPY PATH", "Auto-instrumented baseline",
    "A continuous flow of clean user dispatch requests across 4 backend services.",
    "Dynamic service map topology built in AIOps with zero configuration."
)

draw_quad(
    s, Inches(6.9), Inches(1.8),
    "ACT 2: ERROR STORM", "Contextual traces & logs",
    "Invalid user IDs injected to trigger mock service exceptions and HTTP 500.",
    "SRE clicks an anomaly alert and sees the exact SQL log joined by trace_id."
)

draw_quad(
    s, Inches(0.7), Inches(4.1),
    "ACT 3: BLACK FRIDAY", "Surfacing thread lock contention",
    "High concurrent user volume hits a serialized mutex lock on HotROD DB connections.",
    "Wait times show up clearly as big gaps in trace waterfalls, isolating the bug."
)

draw_quad(
    s, Inches(6.9), Inches(4.1),
    "ACT 4: CASCADING FAILURE", "Real-time incident detection",
    "Simulated user storm ramps from 1 to 50 concurrent requests over 60s.",
    "Helix AIOps automatically detects the cascading trend and opens a critical ticket."
)

add_footer(s, "6 / 10")


# ---------------------------------------------------- 7. Strategic OTel
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "Why OpenTelemetry, Strategically?", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

# Three columns outlining strategic value
draw_pane(s, Inches(0.7), "1. CNCF Graduated", "Industry Standard", [
    "Governed by CNCF (same foundation as Kubernetes).",
    "Massive worldwide adoption by tech giants.",
    "Long-term stability with strict version compatibility.",
    "Broad developer community support.",
    "Safeguards against vendor capture."
])

draw_pane(s, Inches(4.85), "2. Open Protocols", "Freedom from Lock-in", [
    "Instrument application code exactly once.",
    "Supported natively by almost every observability vendor.",
    "Switch backends by updating collector exporter configs.",
    "Zero proprietary SDK libraries embedded in your software.",
    "Avoid costly re-engineering in the future."
], fill_cyan=True)

draw_pane(s, Inches(9.0), "3. Operational Freedom", "Flexible Pipelines", [
    "Single collection agent (Collector) reduces server footprint.",
    "Process, filter, and mask data before it leaves your network.",
    "Simultaneously dispatch metrics, logs, and traces to different backends.",
    "Easily stream data to your analytics team's S3 data lake.",
    "Unified pipeline simplifies on-call configurations."
])

add_footer(s, "7 / 10")


# ---------------------------------------------------- 8. Helix AIOps + OTel
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "Why Helix AIOps on Top of OTel?", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)
add_text(s, "OpenTelemetry provides raw, rich data. Helix AIOps turns that data into direct, actionable answers.", Inches(0.7), Inches(1.4), Inches(12), Inches(0.4), size=14, color=SUBTLE)

# Grid mapping OTel Signal to Helix AIOps value-add
def draw_mapping_row(slide, y, signal, val_add):
    add_panel(slide, Inches(0.7), y, Inches(11.9), Inches(0.9), border=GRID)
    add_text(slide, signal, Inches(0.95), y + Inches(0.2), Inches(3.5), Inches(0.5), size=14, bold=True, color=OTEL_ORANGE)
    add_text(slide, val_add, Inches(4.5), y + Inches(0.2), Inches(7.8), Inches(0.5), size=13, color=INK)

draw_mapping_row(s, Inches(2.0), "OTel Traces", "Helix dynamically builds real-time service topology maps and maps dependencies automatically.")
draw_mapping_row(s, Inches(3.0), "Span Timing / Latency", "AIOps runs localized machine-learning anomaly models to catch performance regressions instantly.")
draw_mapping_row(s, Inches(4.0), "OTel Error Attributes", "Correlates events across services to filter out alarm noise and pinpoint root-cause triggers.")
draw_mapping_row(s, Inches(5.0), "Correlated Logs + Traces", "Supports single-pane investigation of stack traces alongside waterfall timelines.")
draw_mapping_row(s, Inches(6.0), "Custom Attributes (e.g. user.tier)", "Empowers SREs to filter incidents by business priorities (e.g., 'impact on platinum customers').")

add_footer(s, "8 / 10")


# ---------------------------------------------------- 9. Getting Started
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "Three Steps to Production Value", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

add_step(s, 1, "Pick a Pilot Application",
         "Identify a critical microservice app to start. Ideally pick one that experiences intermittent reliability issues to immediately prove observability value.",
         Inches(0.7), Inches(2.0))

add_step(s, 2, "Instrument with OTel",
         "Add the OpenTelemetry SDK to your app's startup. Helix Configurator sidecar automatically detects your environment and templates the collector configs.",
         Inches(4.85), Inches(2.0), num_color=HELIX_CYAN)

add_step(s, 3, "Point Telemetry at AIOps",
         "Enter your Helix API key. Traces, metrics, and logs begin streaming securely immediately, auto-generating maps and launching anomaly detection.",
         Inches(9.0), Inches(2.0))

add_panel(s, Inches(0.7), Inches(5.8), Inches(11.9), Inches(0.9))
add_text(
    s,
    "Next Step: Let's book a half-day interactive workshop to walk your platform team through this exact flow "
    "using your own test application. Time-to-value is less than a single day.",
    Inches(0.95), Inches(5.95), Inches(11.4), Inches(0.6), size=13, color=INK, bold=True
)

add_footer(s, "9 / 10")


# ---------------------------------------------------- 10. Q&A / Close
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, 0, Inches(3.4), prs.slide_width, Inches(0.06), color=OTEL_ORANGE)
add_accent_bar(s, 0, Inches(3.46), prs.slide_width, Inches(0.02), color=HELIX_CYAN)

add_text(
    s, "Questions?",
    Inches(0.7), Inches(2.2), Inches(12), Inches(1),
    size=38, bold=True, color=INK,
)
add_text(
    s, "Book a pilot workshop today at: sales@helix-aiops.io  •  jaeger-hotrod documentation",
    Inches(0.7), Inches(3.6), Inches(12), Inches(0.8),
    size=16, color=SUBTLE,
)
add_text(
    s, "Helix AIOps: OpenTelemetry Observability Delivered",
    Inches(0.7), Inches(4.5), Inches(12), Inches(0.5),
    size=14, color=HELIX_CYAN, bold=True,
)
add_footer(s, "10 / 10")


# ---------------------------------------------------- B1. Optional: Cost / Sampling
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "Cost Control via Tail-Based Sampling", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

add_panel(s, Inches(0.7), Inches(1.8), Inches(5.7), Inches(4.5))
add_text(s, "Before: Naive Data Ingestion", Inches(0.9), Inches(2.0), Inches(5.3), Inches(0.5), size=18, bold=True, color=OTEL_ORANGE)
add_bullets(s, [
    "Ingesting 100% of telemetry, including routine successful operations.",
    "Paying massive storage fees for millions of identical health checks.",
    "Search results are extremely noisy; SREs struggle to find relevant bugs.",
    "Collector buffers are easily overwhelmed during traffic spikes.",
    "High network egress costs from microservices to target backends."
], Inches(0.9), Inches(2.6), Inches(5.3), Inches(3.5), size=13, color=INK)

add_panel(s, Inches(6.9), Inches(1.8), Inches(5.7), Inches(4.5))
add_text(s, "After: Tail-Based Sampling in OTel", Inches(7.1), Inches(2.0), Inches(5.3), Inches(0.5), size=18, bold=True, color=HELIX_CYAN)
add_bullets(s, [
    "Capture 100% of failed traces to ensure you never miss a system issue.",
    "Sample only 1% to 5% of healthy operations to preserve performance baselines.",
    "Filtering happens in the OTel Collector before network dispatch.",
    "Reduce ingestion costs by 60% to 80% without losing visibility.",
    "Toggle and adjust sampling rates in seconds using Helix Configurator."
], Inches(7.1), Inches(2.6), Inches(5.3), Inches(3.5), size=13, color=INK)

add_footer(s, "Backup B1")


# ---------------------------------------------------- B2. Optional: Hybrid Topology
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "Flexible Multi-Cloud Topologies", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

draw_pane(s, Inches(0.7), "SaaS-Only", "Telemetry Direct to Cloud", [
    "Telemetry is sent directly from your services to the Helix cloud.",
    "Easiest configuration with zero local overhead.",
    "Works perfectly for modern cloud-native apps.",
    "Fully encrypted in-transit via TLS."
])

draw_pane(s, Inches(4.85), "Hybrid Gateway", "Collector as Local Gateway", [
    "OTel Collector runs as a local proxy on your network.",
    "Enables local buffering and metrics aggregation.",
    "Slashes cloud egress bandwidth through pre-aggregation.",
    "Supports local tail-based sampling rules."
], fill_cyan=True)

draw_pane(s, Inches(9.0), "Fully On-Premise", "Self-Hosted Control", [
    "OTel Collector and Helix AIOps are both hosted in your private datacenter.",
    "Strictly satisfies extreme data isolation and compliance rules.",
    "Telemetry never exits your physical enterprise firewall.",
    "Allows custom telemetry routing policies."
])

add_footer(s, "Backup B2")


# ---------------------------------------------------- B3. Optional: Build vs Buy
s = prs.slides.add_slide(BLANK)
add_bg(s)
add_accent_bar(s, Inches(0.7), Inches(0.6), Inches(0.4), Inches(0.06), color=OTEL_ORANGE)
add_text(s, "Build Your Own vs. Helix AIOps", Inches(0.7), Inches(0.75), Inches(12), Inches(0.6), size=28, bold=True, color=INK)

add_panel(s, Inches(0.7), Inches(1.8), Inches(5.7), Inches(4.5))
add_text(s, "Build Your Own (DIY Stack)", Inches(0.9), Inches(2.0), Inches(5.3), Inches(0.5), size=18, bold=True, color=OTEL_ORANGE)
add_bullets(s, [
    "Requires maintaining 4 complex engines (Jaeger, Prometheus, Loki, Grafana).",
    "Engineers spend valuable time manually stitching traces and logs by trace_id.",
    "Dashboards only report metrics; they do not perform anomaly analysis.",
    "On-call engineers are inundated with static alert noise.",
    "Tied down: roughly 1 to 2 platform engineers dedicated to maintenance."
], Inches(0.9), Inches(2.6), Inches(5.3), Inches(3.5), size=13, color=INK)

add_panel(s, Inches(6.9), Inches(1.8), Inches(5.7), Inches(4.5))
add_text(s, "Buy: Helix AIOps on OTel", Inches(7.1), Inches(2.0), Inches(5.3), Inches(0.5), size=18, bold=True, color=HELIX_CYAN)
add_bullets(s, [
    "A single fully managed OTLP collector endpoint captures all telemetry.",
    "Correlates raw events automatically into actionable incidents.",
    "Leverages built-in ML modeling to isolate performance regressions.",
    "Consolidates alert sirens down to critical alarms.",
    "Developers focus entirely on shipped features instead of platform maintenance."
], Inches(7.1), Inches(2.6), Inches(5.3), Inches(3.5), size=13, color=INK)

add_footer(s, "Backup B3")

# Save Presentation
OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
prs.save(OUT_PATH)
print(f"Successfully generated presentation at: {OUT_PATH}")
