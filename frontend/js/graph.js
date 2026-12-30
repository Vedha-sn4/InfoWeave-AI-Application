// Lightweight interactive Knowledge Graph renderer (HTML5 Canvas force layout).
// Preserves all entities, relationships, colors and legend while improving
// typography, contrast, node spacing, label collision avoidance and zoom UX.

(function () {
    const TYPE_COLORS = {
        document: { fill: "#f0ebfb", stroke: "#7654cf", text: "#4d3296", label: "Document" },
        person: { fill: "#e8f7f0", stroke: "#2e9b71", text: "#1e6e4f", label: "Person" },
        organization: { fill: "#eef4ff", stroke: "#4671bd", text: "#2f518f", label: "Organization" },
        project: { fill: "#fff5e7", stroke: "#bf8128", text: "#8a5a14", label: "Project" },
        task: { fill: "#fff0f2", stroke: "#c75362", text: "#963542", label: "Task" },
        event: { fill: "#f4eefc", stroke: "#9b59b6", text: "#6f3887", label: "Event" },
        date: { fill: "#f4f1f8", stroke: "#777287", text: "#4f4a5c", label: "Date" },
    };

    const FONT_FAMILY = 'Inter, "Segoe UI", sans-serif';

    function roundRectPath(ctx, x, y, w, h, r) {
        const radius = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
    }

    function boxesOverlap(a, b, pad = 4) {
        return !(
            a.x + a.w + pad < b.x ||
            b.x + b.w + pad < a.x ||
            a.y + a.h + pad < b.y ||
            b.y + b.h + pad < a.y
        );
    }

    class KnowledgeGraphViewer {
        constructor(canvas, onSelectNode) {
            this.canvas = canvas;
            this.ctx = canvas.getContext("2d");
            this.onSelectNode = onSelectNode || (() => {});
            this.tooltipEl = document.getElementById("graph-hover-tooltip");
            this.nodes = [];
            this.edges = [];
            this.nodeMap = new Map();
            this.degreeMap = new Map();
            this.selectedId = null;
            this.hoveredId = null;
            this.draggingNode = null;
            this.panning = false;
            this.panX = 0;
            this.panY = 0;
            this.zoom = 1;
            this.lastMouse = { x: 0, y: 0 };
            this.simFrame = null;
            this.simSteps = 0;
            this.movedDuringDrag = false;
            this.autoFitPending = false;
            this._bindEvents();
            this.resize();
            window.addEventListener("resize", () => this.resize());
        }

        resize() {
            const rect = this.canvas.parentElement.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            const width = Math.max(300, Math.floor(rect.width));
            const height = Math.max(400, Math.floor(rect.height || 560));
            this.width = width;
            this.height = height;
            this.canvas.width = width * dpr;
            this.canvas.height = height * dpr;
            this.canvas.style.width = `${width}px`;
            this.canvas.style.height = `${height}px`;
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            this.draw();
        }

        setData(nodes, edges) {
            const existingPos = new Map(this.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
            const count = Math.max(nodes.length, 1);

            // Compute degree to size & prioritize important hubs naturally
            this.degreeMap = new Map();
            edges.forEach((e) => {
                this.degreeMap.set(e.source, (this.degreeMap.get(e.source) || 0) + 1);
                this.degreeMap.set(e.target, (this.degreeMap.get(e.target) || 0) + 1);
            });

            // Scale initial spread with node count so dense graphs start well spaced
            const spreadBase = Math.max(320, Math.sqrt(count) * 78);

            this.nodes = nodes.map((node, i) => {
                const prev = existingPos.get(node.id);
                const degree = this.degreeMap.get(node.id) || 0;
                const goldenAngle = i * 2.399963229728653;
                const radialFrac = node.entity_type === "document"
                    ? 0.22
                    : node.entity_type === "project" || node.entity_type === "organization"
                        ? 0.45 + 0.25 * Math.sqrt((i + 1) / count)
                        : 0.55 + 0.55 * Math.sqrt((i + 1) / count);
                const baseRadius =
                    node.entity_type === "document"
                        ? 24
                        : node.entity_type === "project"
                            ? 20
                            : node.entity_type === "organization"
                                ? 18
                                : 15;
                const degreeBoost = Math.min(8, Math.floor(degree / 4));
                return {
                    ...node,
                    degree,
                    x: prev ? prev.x : Math.cos(goldenAngle) * spreadBase * radialFrac,
                    y: prev ? prev.y : Math.sin(goldenAngle) * spreadBase * radialFrac,
                    vx: 0,
                    vy: 0,
                    radius: baseRadius + degreeBoost,
                };
            });

            this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
            this.edges = edges
                .map((e) => ({
                    ...e,
                    sourceNode: this.nodeMap.get(e.source),
                    targetNode: this.nodeMap.get(e.target),
                }))
                .filter((e) => e.sourceNode && e.targetNode);

            this.autoFitPending = true;
            this.simSteps = count > 80 ? 180 : 140;
            this._runSimulation();
        }

        fitToView(padding = 72) {
            if (!this.nodes.length) {
                this.panX = 0;
                this.panY = 0;
                this.zoom = 1;
                this.draw();
                return;
            }
            let minX = Infinity;
            let maxX = -Infinity;
            let minY = Infinity;
            let maxY = -Infinity;
            this.nodes.forEach((n) => {
                minX = Math.min(minX, n.x - n.radius);
                maxX = Math.max(maxX, n.x + n.radius);
                minY = Math.min(minY, n.y - n.radius);
                maxY = Math.max(maxY, n.y + n.radius);
            });
            const graphW = Math.max(120, maxX - minX);
            const graphH = Math.max(120, maxY - minY);
            const availW = Math.max(160, this.width - padding * 2);
            const availH = Math.max(160, this.height - padding * 2);
            const fitZoom = Math.min(availW / graphW, availH / graphH, 1.35);
            this.zoom = Math.max(0.28, fitZoom);
            const centerX = (minX + maxX) / 2;
            const centerY = (minY + maxY) / 2;
            this.panX = -centerX * this.zoom;
            this.panY = -centerY * this.zoom;
            this.draw();
        }

        resetView() {
            this.fitToView(72);
        }

        zoomBy(factor, anchorX = this.width / 2, anchorY = this.height / 2) {
            const prevZoom = this.zoom;
            const nextZoom = Math.max(0.25, Math.min(3.0, prevZoom * factor));
            const ratio = nextZoom / prevZoom;
            this.panX = anchorX - this.width / 2 - (anchorX - this.width / 2 - this.panX) * ratio;
            this.panY = anchorY - this.height / 2 - (anchorY - this.height / 2 - this.panY) * ratio;
            this.zoom = nextZoom;
            this.draw();
        }

        setSelected(id) {
            this.selectedId = id;
            const target = this.nodeMap.get(id);
            if (target) {
                this.panX = -target.x * this.zoom;
                this.panY = -target.y * this.zoom;
            }
            this.draw();
        }

        _screenToWorld(x, y) {
            return {
                x: (x - this.width / 2 - this.panX) / this.zoom,
                y: (y - this.height / 2 - this.panY) / this.zoom,
            };
        }

        _worldToScreen(x, y) {
            return {
                x: this.width / 2 + this.panX + x * this.zoom,
                y: this.height / 2 + this.panY + y * this.zoom,
            };
        }

        _hitTest(worldX, worldY) {
            const pad = Math.max(5, 7 / this.zoom);
            for (let i = this.nodes.length - 1; i >= 0; i--) {
                const n = this.nodes[i];
                const dx = worldX - n.x;
                const dy = worldY - n.y;
                if (dx * dx + dy * dy <= (n.radius + pad) * (n.radius + pad)) {
                    return n;
                }
            }
            return null;
        }

        _updateTooltip(node, sx, sy) {
            if (!this.tooltipEl) return;
            if (!node) {
                this.tooltipEl.hidden = true;
                return;
            }
            const style = TYPE_COLORS[node.entity_type] || TYPE_COLORS.date;
            this.tooltipEl.replaceChildren();
            const head = document.createElement("div");
            head.className = "graph-tooltip-head";
            const badge = document.createElement("span");
            badge.className = "graph-tooltip-type";
            badge.style.background = style.fill;
            badge.style.color = style.text;
            badge.style.borderColor = style.stroke;
            badge.textContent = style.label;
            const deg = document.createElement("small");
            deg.textContent = `${node.degree || 0} link${node.degree === 1 ? "" : "s"}`;
            head.append(badge, deg);

            const title = document.createElement("strong");
            title.textContent = node.name || "Unknown entity";
            this.tooltipEl.append(head, title);
            if (node.description && node.description !== node.name) {
                const desc = document.createElement("p");
                desc.textContent = node.description.slice(0, 140);
                this.tooltipEl.appendChild(desc);
            }

            const left = Math.min(Math.max(12, sx + 16), Math.max(12, this.width - 255));
            const top = Math.min(Math.max(12, sy - 10), Math.max(12, this.height - 110));
            this.tooltipEl.style.left = `${left}px`;
            this.tooltipEl.style.top = `${top}px`;
            this.tooltipEl.hidden = false;
        }

        _bindEvents() {
            this.canvas.addEventListener("pointerdown", (e) => {
                const rect = this.canvas.getBoundingClientRect();
                const sx = e.clientX - rect.left;
                const sy = e.clientY - rect.top;
                const world = this._screenToWorld(sx, sy);
                const hit = this._hitTest(world.x, world.y);
                this.lastMouse = { x: sx, y: sy };
                this.movedDuringDrag = false;
                if (hit) {
                    this.draggingNode = hit;
                } else {
                    this.panning = true;
                }
                this.canvas.setPointerCapture(e.pointerId);
            });

            this.canvas.addEventListener("pointermove", (e) => {
                const rect = this.canvas.getBoundingClientRect();
                const sx = e.clientX - rect.left;
                const sy = e.clientY - rect.top;
                const dx = sx - this.lastMouse.x;
                const dy = sy - this.lastMouse.y;
                if (Math.abs(dx) > 2 || Math.abs(dy) > 2) this.movedDuringDrag = true;
                this.lastMouse = { x: sx, y: sy };

                if (this.draggingNode) {
                    const world = this._screenToWorld(sx, sy);
                    this.draggingNode.x = world.x;
                    this.draggingNode.y = world.y;
                    this._updateTooltip(null);
                    this.draw();
                    return;
                }
                if (this.panning) {
                    this.panX += dx;
                    this.panY += dy;
                    this._updateTooltip(null);
                    this.draw();
                    return;
                }
                const world = this._screenToWorld(sx, sy);
                const hit = this._hitTest(world.x, world.y);
                const nextHover = hit ? hit.id : null;
                this._updateTooltip(hit, sx, sy);
                if (nextHover !== this.hoveredId) {
                    this.hoveredId = nextHover;
                    this.canvas.style.cursor = hit ? "pointer" : "grab";
                    this.draw();
                }
            });

            this.canvas.addEventListener("pointerleave", () => {
                this._updateTooltip(null);
                if (this.hoveredId) {
                    this.hoveredId = null;
                    this.draw();
                }
            });

            this.canvas.addEventListener("pointerup", (e) => {
                if (this.draggingNode && !this.movedDuringDrag) {
                    this.selectedId = this.draggingNode.id;
                    this.onSelectNode(this.draggingNode);
                } else if (!this.draggingNode && !this.movedDuringDrag && this.panning) {
                    this.selectedId = null;
                }
                this.draggingNode = null;
                this.panning = false;
                if (this.canvas.hasPointerCapture(e.pointerId)) {
                    this.canvas.releasePointerCapture(e.pointerId);
                }
                this.draw();
            });

            this.canvas.addEventListener(
                "wheel",
                (e) => {
                    e.preventDefault();
                    const rect = this.canvas.getBoundingClientRect();
                    const factor = e.deltaY < 0 ? 1.14 : 0.88;
                    this.zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top);
                },
                { passive: false }
            );
        }

        _runSimulation() {
            if (this.simFrame) cancelAnimationFrame(this.simFrame);
            const step = () => {
                if (this.simSteps <= 0) {
                    this.simFrame = null;
                    if (this.autoFitPending) {
                        this.autoFitPending = false;
                        this.fitToView(72);
                    } else {
                        this.draw();
                    }
                    return;
                }
                this._applyForces();
                this.simSteps -= 1;
                if (this.simSteps % 3 === 0 || this.simSteps === 0) {
                    if (this.autoFitPending) {
                        this.fitToView(72);
                    } else {
                        this.draw();
                    }
                }
                this.simFrame = requestAnimationFrame(step);
            };
            this.simFrame = requestAnimationFrame(step);
        }

        _applyForces() {
            const nodes = this.nodes;
            const n = nodes.length;
            const repulsion = n > 80 ? 8500 : 6200;
            const springBase = n > 80 ? 155 : 135;
            const springK = 0.04;
            const damping = 0.78;
            const centerGravity = 0.008;

            for (let i = 0; i < n; i++) {
                const a = nodes[i];
                for (let j = i + 1; j < n; j++) {
                    const b = nodes[j];
                    let dx = b.x - a.x;
                    let dy = b.y - a.y;
                    let distSq = dx * dx + dy * dy;
                    if (distSq < 1) {
                        dx = 1;
                        dy = 0.5;
                        distSq = 1.25;
                    }
                    const dist = Math.sqrt(distSq);
                    // Force repulsion
                    const force = repulsion / distSq;
                    let fx = (dx / dist) * force;
                    let fy = (dy / dist) * force;

                    // Hard minimum separation so circles and nearby labels never pile up
                    const minDist = a.radius + b.radius + 36;
                    if (dist < minDist) {
                        const push = (minDist - dist) * 0.25;
                        fx += (dx / dist) * push;
                        fy += (dy / dist) * push;
                    }

                    a.vx -= fx;
                    a.vy -= fy;
                    b.vx += fx;
                    b.vy += fy;
                }
            }

            for (const edge of this.edges) {
                const a = edge.sourceNode;
                const b = edge.targetNode;
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const dist = Math.sqrt(dx * dx + dy * dy) || 1;
                const targetLen =
                    springBase +
                    (a.entity_type === "document" || b.entity_type === "document" ? 40 : 0);
                const diff = dist - targetLen;
                const fx = (dx / dist) * diff * springK;
                const fy = (dy / dist) * diff * springK;
                a.vx += fx;
                a.vy += fy;
                b.vx -= fx;
                b.vy -= fy;
            }

            for (const node of nodes) {
                if (node === this.draggingNode) continue;
                node.vx = (node.vx - node.x * centerGravity) * damping;
                node.vy = (node.vy - node.y * centerGravity) * damping;
                node.x += Math.max(-24, Math.min(24, node.vx));
                node.y += Math.max(-24, Math.min(24, node.vy));
            }
        }

        _labelPriority(node, focusId, neighborSet) {
            if (node.id === this.selectedId) return 1000;
            if (node.id === this.hoveredId) return 950;
            if (focusId && neighborSet.has(node.id)) return 700 + (node.degree || 0);
            if (node.entity_type === "document") return 500 + (node.degree || 0);
            if (node.entity_type === "project") return 420 + (node.degree || 0);
            if (node.entity_type === "organization") return 340 + (node.degree || 0);
            if (node.entity_type === "person") return 280 + (node.degree || 0);
            if (node.entity_type === "task") return 180 + (node.degree || 0);
            return 100 + (node.degree || 0);
        }

        draw() {
            const ctx = this.ctx;
            ctx.clearRect(0, 0, this.width, this.height);

            const focusId = this.selectedId || this.hoveredId;
            const neighborSet = new Set();
            if (focusId) {
                neighborSet.add(focusId);
                this.edges.forEach((e) => {
                    if (e.source === focusId) neighborSet.add(e.target);
                    if (e.target === focusId) neighborSet.add(e.source);
                });
            }

            // 1. World-space edges & nodes
            ctx.save();
            ctx.translate(this.width / 2 + this.panX, this.height / 2 + this.panY);
            ctx.scale(this.zoom, this.zoom);

            this.edges.forEach((edge) => {
                const active = focusId && (edge.source === focusId || edge.target === focusId);
                const dimmed = focusId && !active;
                ctx.beginPath();
                ctx.moveTo(edge.sourceNode.x, edge.sourceNode.y);
                ctx.lineTo(edge.targetNode.x, edge.targetNode.y);
                ctx.strokeStyle = active
                    ? "#7654cf"
                    : dimmed
                        ? "rgba(210,204,224,0.28)"
                        : "rgba(182,171,208,0.65)";
                ctx.lineWidth = active ? 2.4 / Math.min(this.zoom, 1.3) : 1.15;
                ctx.stroke();
            });

            this.nodes.forEach((node) => {
                const style = TYPE_COLORS[node.entity_type] || TYPE_COLORS.date;
                const isSelected = node.id === this.selectedId;
                const isHovered = node.id === this.hoveredId;
                const dimmed = focusId && !neighborSet.has(node.id);

                ctx.save();
                ctx.globalAlpha = dimmed ? 0.25 : 1;

                if (isSelected || isHovered) {
                    ctx.beginPath();
                    ctx.arc(node.x, node.y, node.radius + 9, 0, Math.PI * 2);
                    ctx.fillStyle = isSelected
                        ? "rgba(118,84,207,0.18)"
                        : "rgba(118,84,207,0.11)";
                    ctx.fill();
                }

                ctx.beginPath();
                ctx.arc(
                    node.x,
                    node.y,
                    node.radius + (isSelected ? 4 : isHovered ? 2.5 : 0),
                    0,
                    Math.PI * 2
                );
                ctx.fillStyle = style.fill;
                ctx.fill();
                ctx.lineWidth = isSelected ? 3.2 : isHovered ? 2.5 : 1.8;
                ctx.strokeStyle = isSelected ? "#6341bb" : style.stroke;
                ctx.stroke();

                ctx.font = `700 ${Math.max(10, Math.round(node.radius * 0.62))}px ${FONT_FAMILY}`;
                ctx.fillStyle = style.text;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                const glyph = (style.label || "?").charAt(0).toUpperCase();
                ctx.fillText(glyph, node.x, node.y + 0.5);

                ctx.restore();
            });

            ctx.restore();

            // 2. Screen-space crisp labels with collision avoidance (always legible regardless of zoom!)
            const placedBoxes = [];

            // Active edge relationship labels in screen space
            if (focusId || this.zoom >= 1.15) {
                this.edges.forEach((edge) => {
                    const active = focusId && (edge.source === focusId || edge.target === focusId);
                    if (!active && this.zoom < 1.35) return;
                    const p1 = this._worldToScreen(edge.sourceNode.x, edge.sourceNode.y);
                    const p2 = this._worldToScreen(edge.targetNode.x, edge.targetNode.y);
                    const mx = (p1.x + p2.x) / 2;
                    const my = (p1.y + p2.y) / 2;
                    if (mx < -40 || my < -40 || mx > this.width + 40 || my > this.height + 40) return;

                    const relText = String(edge.relation_type || "").replaceAll("_", " ");
                    if (!relText) return;
                    ctx.font = `600 11px ${FONT_FAMILY}`;
                    const tw = ctx.measureText(relText).width;
                    const box = { x: mx - tw / 2 - 5, y: my - 9, w: tw + 10, h: 17 };
                    if (!active && placedBoxes.some((b) => boxesOverlap(box, b, 3))) return;
                    placedBoxes.push(box);

                    ctx.save();
                    roundRectPath(ctx, box.x, box.y, box.w, box.h, 5);
                    ctx.fillStyle = active ? "rgba(240,235,251,0.96)" : "rgba(255,255,255,0.88)";
                    ctx.fill();
                    ctx.strokeStyle = active ? "#c9b9ee" : "#ece7f4";
                    ctx.lineWidth = 1;
                    ctx.stroke();
                    ctx.fillStyle = active ? "#5132a1" : "#645f75";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText(relText, mx, my);
                    ctx.restore();
                });
            }

            // Node labels ordered by priority (selected -> hovered -> neighbors -> hubs -> rest)
            const orderedNodes = [...this.nodes].sort(
                (a, b) =>
                    this._labelPriority(b, focusId, neighborSet) -
                    this._labelPriority(a, focusId, neighborSet)
            );

            orderedNodes.forEach((node) => {
                const style = TYPE_COLORS[node.entity_type] || TYPE_COLORS.date;
                const isSelected = node.id === this.selectedId;
                const isHovered = node.id === this.hoveredId;
                const isNeighbor = focusId && neighborSet.has(node.id);
                const isMajor =
                    node.entity_type === "document" ||
                    node.entity_type === "project" ||
                    node.entity_type === "organization";
                const dimmed = focusId && !isNeighbor;

                if (dimmed && !isMajor && this.zoom < 0.7) return;

                const screen = this._worldToScreen(node.x, node.y);
                const screenRadius = node.radius * this.zoom;
                if (
                    screen.x < -140 ||
                    screen.y < -60 ||
                    screen.x > this.width + 140 ||
                    screen.y > this.height + 60
                ) {
                    return;
                }

                // Exact requested typography scale: 13-14px normal, 15-16px selected/important
                const fontSize = isSelected || isHovered
                    ? 15.5
                    : node.entity_type === "document" || isNeighbor
                        ? 14
                        : isMajor
                            ? 13.5
                            : 13;
                const fontWeight = isSelected || isHovered || node.entity_type === "document" ? 700 : 600;
                ctx.font = `${fontWeight} ${fontSize}px ${FONT_FAMILY}`;

                const rawName = String(node.name || "");
                const maxChars = isSelected || isHovered ? 42 : this.zoom >= 1.2 ? 32 : 24;
                const label = rawName.length > maxChars ? `${rawName.slice(0, maxChars - 1)}…` : rawName;

                const textWidth = ctx.measureText(label).width;
                const padX = isSelected || isHovered ? 8 : 6;
                const boxH = fontSize + 8;
                const boxW = textWidth + padX * 2;
                const boxX = screen.x - boxW / 2;
                const boxY = screen.y + Math.max(screenRadius, 10) + 6;
                const box = { x: boxX, y: boxY, w: boxW, h: boxH };

                // Avoid overlapping labels (selected & hovered always render!)
                const forceShow = isSelected || isHovered || (focusId && isNeighbor && neighborSet.size <= 16);
                if (!forceShow && placedBoxes.some((b) => boxesOverlap(box, b, 4))) {
                    return;
                }
                placedBoxes.push(box);

                ctx.save();
                ctx.globalAlpha = dimmed ? 0.35 : 1;

                roundRectPath(ctx, boxX, boxY, boxW, boxH, 7);
                ctx.fillStyle = isSelected
                    ? "#7654cf"
                    : isHovered
                        ? "#f0ebfb"
                        : "rgba(255,255,255,0.94)";
                ctx.fill();
                ctx.lineWidth = isSelected || isHovered ? 1.5 : 1;
                ctx.strokeStyle = isSelected
                    ? "#6341bb"
                    : isHovered
                        ? style.stroke
                        : "rgba(220,213,234,0.95)";
                ctx.stroke();

                ctx.fillStyle = isSelected ? "#ffffff" : "#1f1b30";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(label, screen.x, boxY + boxH / 2 + 0.5);
                ctx.restore();
            });
        }
    }

    window.InfoWeaveGraph = {
        TYPE_COLORS,
        KnowledgeGraphViewer,
    };
})();
