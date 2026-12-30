// Lightweight zero-dependency SVG charts matching the InfoWeave AI design palette.
// Uses existing CSS variables so charts stay visually unified and work offline.

(function () {
    const COLORS = {
        violet: "#7654cf",
        violetSoft: "#b49ce8",
        green: "#2e9b71",
        amber: "#bf8128",
        red: "#c75362",
        muted: "#9791a7",
        indigo: "#4671bd",
        teal: "#2d8a8a",
    };

    function createSvgEl(tag, attrs = {}) {
        const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
        Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
        return el;
    }

    function renderEmpty(container, message) {
        container.replaceChildren();
        const p = document.createElement("p");
        p.className = "empty-state chart-empty";
        p.textContent = message;
        container.appendChild(p);
    }

    function renderHorizontalBars(container, items, emptyMessage = "No data yet.") {
        if (!container) return;
        const valid = (items || []).filter((item) => item && Number(item.value) >= 0);
        const maxVal = Math.max(...valid.map((item) => Number(item.value)), 0);
        if (!valid.length || maxVal === 0) {
            renderEmpty(container, emptyMessage);
            return;
        }
        container.replaceChildren();
        const wrap = document.createElement("div");
        wrap.className = "bar-chart-list";
        valid.forEach((item) => {
            const val = Number(item.value) || 0;
            const pct = maxVal > 0 ? Math.round((val / maxVal) * 100) : 0;
            const row = document.createElement("div");
            row.className = "bar-chart-row";

            const head = document.createElement("div");
            head.className = "bar-chart-meta";
            const label = document.createElement("span");
            label.textContent = item.label;
            const count = document.createElement("strong");
            count.textContent = String(val);
            head.append(label, count);

            const track = document.createElement("div");
            track.className = "bar-chart-track";
            const fill = document.createElement("div");
            fill.className = "bar-chart-fill";
            fill.style.width = `${Math.max(val > 0 ? 4 : 0, pct)}%`;
            fill.style.background = item.color || COLORS.violet;
            track.appendChild(fill);

            row.append(head, track);
            wrap.appendChild(row);
        });
        container.appendChild(wrap);
    }

    function renderDonut(container, segments, centerLabel = "Total", emptyMessage = "No data yet.") {
        if (!container) return;
        const total = (segments || []).reduce((sum, s) => sum + (Number(s.value) || 0), 0);
        if (total === 0) {
            renderEmpty(container, emptyMessage);
            return;
        }
        container.replaceChildren();
        const layout = document.createElement("div");
        layout.className = "donut-chart-layout";

        const size = 128;
        const stroke = 16;
        const radius = (size - stroke) / 2;
        const circumference = 2 * Math.PI * radius;
        const svg = createSvgEl("svg", {
            width: size,
            height: size,
            viewBox: `0 0 ${size} ${size}`,
            class: "donut-svg",
            role: "img",
            "aria-label": `${centerLabel}: ${total}`,
        });

        svg.appendChild(
            createSvgEl("circle", {
                cx: size / 2,
                cy: size / 2,
                r: radius,
                fill: "none",
                stroke: "#f0edf5",
                "stroke-width": stroke,
            })
        );

        let offset = 0;
        segments.forEach((seg) => {
            const val = Number(seg.value) || 0;
            if (val <= 0) return;
            const dash = (val / total) * circumference;
            svg.appendChild(
                createSvgEl("circle", {
                    cx: size / 2,
                    cy: size / 2,
                    r: radius,
                    fill: "none",
                    stroke: seg.color || COLORS.violet,
                    "stroke-width": stroke,
                    "stroke-dasharray": `${dash} ${circumference - dash}`,
                    "stroke-dashoffset": -offset,
                    transform: `rotate(-90 ${size / 2} ${size / 2})`,
                })
            );
            offset += dash;
        });

        const totalText = createSvgEl("text", {
            x: size / 2,
            y: size / 2 - 2,
            "text-anchor": "middle",
            class: "donut-total",
        });
        totalText.textContent = String(total);
        const subText = createSvgEl("text", {
            x: size / 2,
            y: size / 2 + 14,
            "text-anchor": "middle",
            class: "donut-label",
        });
        subText.textContent = centerLabel;
        svg.append(totalText, subText);

        const legend = document.createElement("div");
        legend.className = "donut-legend";
        segments.forEach((seg) => {
            const row = document.createElement("div");
            row.className = "donut-legend-row";
            const dot = document.createElement("span");
            dot.className = "legend-dot";
            dot.style.background = seg.color || COLORS.violet;
            const name = document.createElement("span");
            name.textContent = seg.label;
            const val = document.createElement("strong");
            val.textContent = String(Number(seg.value) || 0);
            row.append(dot, name, val);
            legend.appendChild(row);
        });

        layout.append(svg, legend);
        container.appendChild(layout);
    }

    function renderActivityBars(container, series, emptyMessage = "No uploads recorded in this period.") {
        if (!container) return;
        const points = Array.isArray(series) ? series : [];
        const maxVal = Math.max(...points.map((p) => Number(p.count) || 0), 0);
        if (!points.length || maxVal === 0) {
            renderEmpty(container, emptyMessage);
            return;
        }
        container.replaceChildren();
        const chart = document.createElement("div");
        chart.className = "activity-bars";

        points.forEach((point) => {
            const count = Number(point.count) || 0;
            const col = document.createElement("div");
            col.className = "activity-bar-col";
            col.title = `${point.date}: ${count} upload${count === 1 ? "" : "s"}`;

            const barWrap = document.createElement("div");
            barWrap.className = "activity-bar-track";
            const bar = document.createElement("div");
            bar.className = "activity-bar-fill";
            bar.style.height = `${count > 0 ? Math.max(12, Math.round((count / maxVal) * 100)) : 3}%`;
            if (count === 0) bar.classList.add("is-zero");
            barWrap.appendChild(bar);

            const label = document.createElement("span");
            label.className = "activity-bar-label";
            label.textContent = String(point.date || "").slice(5);
            col.append(barWrap, label);
            chart.appendChild(col);
        });

        container.appendChild(chart);
    }

    window.InfoWeaveCharts = {
        COLORS,
        renderHorizontalBars,
        renderDonut,
        renderActivityBars,
    };
})();
