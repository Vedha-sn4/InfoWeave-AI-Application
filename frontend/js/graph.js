// Lightweight interactive Knowledge Graph renderer (HTML5 Canvas force layout).
// Zero external dependencies, works offline, styled with the InfoWeave AI palette.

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

    class KnowledgeGraphViewer {
        constructor(canvas, onSelectNode) {
            this.canvas = canvas;
            this.ctx = canvas.getContext("2d");
            this.onSelectNode = onSelectNode || (() => {});
            this.nodes = [];
            this.edges = [];
            this.nodeMap = new Map();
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
            this._bindEvents();
            this.resize();
            window.addEventListener("resize", () => this.resize());
        }

        resize() {
            const rect = this.canvas.parentElement.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            const width = Math.max(300, Math.floor(rect.width));
            const height = Math.max(360, Math.floor(rect.height || 480));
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
            const spread = Math.min(this.width || 700, this.height || 460) * 0.36;

            this.nodes = nodes.map((node, i) => {
                const prev = existingPos.get(node.id);
                const angle = (2 * Math.PI * i) / count;
                const radiusBoost = node.entity_type === "document" ? 0.38 : 1;
                return {
                    ...node,
                    x: prev ? prev.x : Math.cos(angle) * spread * radiusBoost,
                    y: prev ? prev.y : Math.sin(angle) * spread * radiusBoost,
                    vx: 0,
                    vy: 0,
                    radius: node.entity_type === "document" ? 22 : node.entity_type === "project" ? 18 : 15,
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

            this.panX = 0;
            this.panY = 0;
            this.zoom = 1;
            this.simSteps = Math.min(220, 90 + this.nodes.length * 2);
            this._runSimulation();
        }

        resetView() {
            this.panX = 0;
            this.panY = 0;
            this.zoom = 1;
            this.draw();
        }

        zoomBy(factor) {
            this.zoom = Math.max(0.35, Math.min(2.8, this.zoom * factor));
            this.draw();
        }

        setSelected(id) {
            this.selectedId = id;
            this.draw();
        }

        _screenToWorld(x, y) {
            return {
                x: (x - this.width / 2 - this.panX) / this.zoom,
                y: (y - this.height / 2 - this.panY) / this.zoom,
            };
        }

        _hitTest(worldX, worldY) {
            for (let i = this.nodes.length - 1; i >= 0; i--) {
                const n = this.nodes[i];
                const dx = worldX - n.x;
                const dy = worldY - n.y;
                if (dx * dx + dy * dy <= (n.radius + 5) * (n.radius + 5)) {
                    return n;
                }
            }
            return null;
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
                    this.draw();
                    return;
                }
                if (this.panning) {
                    this.panX += dx;
                    this.panY += dy;
                    this.draw();
                    return;
                }
                const world = this._screenToWorld(sx, sy);
                const hit = this._hitTest(world.x, world.y);
                const nextHover = hit ? hit.id : null;
                if (nextHover !== this.hoveredId) {
                    this.hoveredId = nextHover;
                    this.canvas.style.cursor = hit ? "pointer" : "grab";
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
                    const factor = e.deltaY < 0 ? 1.12 : 0.9;
                    this.zoomBy(factor);
                },
                { passive: false }
            );
        }

        _runSimulation() {
            if (this.simFrame) cancelAnimationFrame(this.simFrame);
            const step = () => {
                if (this.simSteps <= 0) {
                    this.simFrame = null;
                    this.draw();
                    return;
                }
                this._applyForces();
                this.simSteps -= 1;
                this.draw();
                this.simFrame = requestAnimationFrame(step);
            };
            this.simFrame = requestAnimationFrame(step);
        }

        _applyForces() {
            const nodes = this.nodes;
            const n = nodes.length;
            const repulsion = 3400;
            const springLen = 105;
            const springK = 0.045;
            const damping = 0.82;
            const centerGravity = 0.012;

            for (let i = 0; i < n; i++) {
                for (let j = i + 1; j < n; j++) {
                    const a = nodes[i];
                    const b = nodes[j];
                    let dx = b.x - a.x;
                    let dy = b.y - a.y;
                    let distSq = dx * dx + dy * dy;
                    if (distSq < 1) {
                        dx = 1;
                        dy = 1;
                        distSq = 2;
                    }
                    const dist = Math.sqrt(distSq);
                    const force = repulsion / distSq;
                    const fx = (dx / dist) * force;
                    const fy = (dy / dist) * force;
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
                const diff = dist - springLen;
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
                node.x += Math.max(-18, Math.min(18, node.vx));
                node.y += Math.max(-18, Math.min(18, node.vy));
            }
        }

        draw() {
            const ctx = this.ctx;
            ctx.clearRect(0, 0, this.width, this.height);
            ctx.save();
            ctx.translate(this.width / 2 + this.panX, this.height / 2 + this.panY);
            ctx.scale(this.zoom, this.zoom);

            const focusId = this.selectedId || this.hoveredId;
            const neighborSet = new Set();
            if (focusId) {
                neighborSet.add(focusId);
                this.edges.forEach((e) => {
                    if (e.source === focusId) neighborSet.add(e.target);
                    if (e.target === focusId) neighborSet.add(e.source);
                });
            }

            // Draw edges
            this.edges.forEach((edge) => {
                const active = focusId && (edge.source === focusId || edge.target === focusId);
                const dimmed = focusId && !active;
                ctx.beginPath();
                ctx.moveTo(edge.sourceNode.x, edge.sourceNode.y);
                ctx.lineTo(edge.targetNode.x, edge.targetNode.y);
                ctx.strokeStyle = active ? "#7654cf" : dimmed ? "rgba(210,204,224,0.35)" : "#ded8eb";
                ctx.lineWidth = active ? 2 : 1.1;
                ctx.stroke();

                if (active || this.zoom > 1.25) {
                    const mx = (edge.sourceNode.x + edge.targetNode.x) / 2;
                    const my = (edge.sourceNode.y + edge.targetNode.y) / 2;
                    ctx.font = "600 9px Inter, Segoe UI, sans-serif";
                    ctx.fillStyle = "#6341bb";
                    ctx.textAlign = "center";
                    ctx.fillText(String(edge.relation_type || "").replaceAll("_", " "), mx, my - 3);
                }
            });

            // Draw nodes
            this.nodes.forEach((node) => {
                const style = TYPE_COLORS[node.entity_type] || TYPE_COLORS.date;
                const isSelected = node.id === this.selectedId;
                const isHovered = node.id === this.hoveredId;
                const dimmed = focusId && !neighborSet.has(node.id);

                ctx.save();
                ctx.globalAlpha = dimmed ? 0.3 : 1;

                ctx.beginPath();
                ctx.arc(node.x, node.y, node.radius + (isSelected ? 4 : isHovered ? 2 : 0), 0, Math.PI * 2);
                ctx.fillStyle = style.fill;
                ctx.fill();
                ctx.lineWidth = isSelected ? 3 : isHovered ? 2.2 : 1.5;
                ctx.strokeStyle = style.stroke;
                ctx.stroke();

                // Short glyph inside node
                ctx.font = "700 10px Inter, Segoe UI, sans-serif";
                ctx.fillStyle = style.text;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                const glyph = (style.label || "?").charAt(0).toUpperCase();
                ctx.fillText(glyph, node.x, node.y + 0.5);

                // Node caption
                const rawLabel = String(node.name || "");
                const label = rawLabel.length > 22 ? `${rawLabel.slice(0, 21)}…` : rawLabel;
                ctx.font = isSelected || isHovered ? "700 10px Inter, Segoe UI, sans-serif" : "600 9.5px Inter, Segoe UI, sans-serif";
                ctx.fillStyle = "#28243a";
                ctx.textBaseline = "top";
                ctx.fillText(label, node.x, node.y + node.radius + 5);

                ctx.restore();
            });

            ctx.restore();
        }
    }

    window.InfoWeaveGraph = {
        TYPE_COLORS,
        KnowledgeGraphViewer,
    };
})();
