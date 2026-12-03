/**
 * HarmonicSphere.js
 * A pluggable, zero-dependency HTML5 Canvas 3D wireframe sphere module.
 * Features high-density optical moiré grids, cyan-to-magenta-to-amber gradients,
 * interactive cursor hover wave ripples, drag rotation, and audio simulation.
 *
 * Usage:
 *   const sphere = new HarmonicSphere('#myCanvas', {
 *       latBands: 72,
 *       lonBands: 72,
 *       hoverWaveStrength: 0.14
 *   });
 */
(function (global, factory) {
    if (typeof exports === 'object' && typeof module !== 'undefined') {
        module.exports = factory();
    } else if (typeof define === 'function' && define.amd) {
        define(factory);
    } else {
        global.HarmonicSphere = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    class HarmonicSphere {
        /**
         * @param {HTMLElement|string} target - Canvas element, container element (e.g. '#cube'), or CSS selector
         * @param {Object} options - Optional configuration overrides
         */
        constructor(target, options = {}) {
            const el = typeof target === 'string'
                ? document.querySelector(target)
                : target;

            if (!el) {
                throw new Error('HarmonicSphere: Target element or selector not found.');
            }

            // Support passing either a <canvas> directly or a wrapper <div> (like #cube or .hero-media)
            if (el instanceof HTMLCanvasElement) {
                this.canvas = el;
                this._createdCanvas = false;
            } else {
                this.canvas = document.createElement('canvas');
                this.canvas.style.display = 'block';
                this.canvas.style.width = '100%';
                this.canvas.style.height = '100%';
                el.appendChild(this.canvas);
                this._createdCanvas = true;
            }

            this.ctx = this.canvas.getContext('2d', { alpha: true });

            // Merge defaults with user options
            this.config = Object.assign({
                latBands: 72,
                lonBands: 72,
                baseWaveAmplitude: 0.015,
                hoverWaveStrength: 0.14,
                hoverRadius: 0.65,
                audioSimActive: false,
                autoRotateSpeed: 0.0022,
                radiusRatio: 0.36,
                backgroundColor: null, // null = transparent canvas; or pass hex/rgb e.g. '#161c22'
                interactive: true,
                globalHover: false, // Set true if placed behind text overlays (e.g., .hero-media)
                rotX: 0.38,
                rotY: -0.45,
                rotZ: 0.15
            }, options);

            // Internal animation & physics state
            this.time = 0;
            this.isDestroyed = false;
            this.rafId = null;

            // Drag & Inertia state
            this.isDragging = false;
            this.lastX = 0;
            this.lastY = 0;
            this.velX = 0;
            this.velY = 0;

            // Hover & Ripple state
            this.isHovering = false;
            this.pointerNorm = { x: 0, y: 0, active: false };
            this.hoverIntensity = 0;
            this.ripples = []; // Dynamic click/hover shockwaves: { nx, ny, nz, birth, strength }
            this.lastRippleSpawn = 0;

            // Viewport geometry
            this.width = 0;
            this.height = 0;
            this.centerX = 0;
            this.centerY = 0;
            this.sphereRadius = 0;

            // Bind event handlers
            this._onResize = this.resize.bind(this);
            this._onMouseDown = this._handlePointerDown.bind(this);
            this._onMouseMove = this._handlePointerMove.bind(this);
            this._onMouseUp = this._handlePointerUp.bind(this);
            this._onMouseLeave = this._handlePointerLeave.bind(this);
            this._onTouchStart = this._handleTouchStart.bind(this);
            this._onTouchMove = this._handleTouchMove.bind(this);
            this._onTouchEnd = this._handlePointerUp.bind(this);
            this._loop = this.render.bind(this);

            this._init();
        }

        /**
         * Initializes sizing, listeners, and starts render loop
         */
        _init() {
            this.resize();
            window.addEventListener('resize', this._onResize);

            if (this.config.interactive) {
                this.canvas.style.cursor = 'grab';
                this.canvas.addEventListener('mousedown', this._onMouseDown);
                (this.config.globalHover ? window : this.canvas).addEventListener('mousemove', this._onMouseMove);
                this.canvas.addEventListener('mouseleave', this._onMouseLeave);
                window.addEventListener('mouseup', this._onMouseUp);

                this.canvas.addEventListener('touchstart', this._onTouchStart, { passive: true });
                this.canvas.addEventListener('touchmove', this._onTouchMove, { passive: true });
                window.addEventListener('touchend', this._onTouchEnd);
            }

            this.rafId = requestAnimationFrame(this._loop);
        }

        /**
         * Updates canvas dimensions based on its parent container or window size
         */
        resize() {
            if (this.isDestroyed) return;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const rect = this.canvas.parentElement
                ? this.canvas.parentElement.getBoundingClientRect()
                : { width: window.innerWidth, height: window.innerHeight };

            this.width = rect.width || window.innerWidth;
            this.height = rect.height || window.innerHeight;

            this.canvas.width = this.width * dpr;
            this.canvas.height = this.height * dpr;
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            this.centerX = this.width / 2;
            this.centerY = this.height / 2;
            this.sphereRadius = Math.min(this.width, this.height) * this.config.radiusRatio;
        }

        /**
         * Dynamically update configuration options at runtime
         * @param {Object} newOptions
         */
        setOptions(newOptions) {
            Object.assign(this.config, newOptions);
            if (newOptions.radiusRatio !== undefined) {
                this.resize();
            }
        }

        /**
         * Resets the sphere's 3D orientation and clears active ripples
         */
        resetView() {
            this.config.rotX = 0.38;
            this.config.rotY = -0.45;
            this.config.rotZ = 0.15;
            this.velX = 0;
            this.velY = 0;
            this.ripples = [];
        }

        /**
         * Spawns a localized harmonic wave ripple at a 3D surface normal
         */
        triggerWaveAt(nx, ny, nz, strength = 1.0) {
            this.ripples.push({
                nx,
                ny,
                nz,
                birth: this.time,
                strength
            });
            // Cap active ripples for steady 60fps performance
            if (this.ripples.length > 8) {
                this.ripples.shift();
            }
        }

        /**
         * Maps 2D pointer screen coordinates to a 3D point on the front hemisphere
         */
        _updatePointer3D(clientX, clientY) {
            const rect = this.canvas.getBoundingClientRect();
            const x = clientX - rect.left;
            const y = clientY - rect.top;

            const dx = (x - this.centerX) / this.sphereRadius;
            const dy = (y - this.centerY) / this.sphereRadius;
            const distSq = dx * dx + dy * dy;

            // Check if pointer is over or near the sphere silhouette
            if (distSq <= 1.25) {
                this.isHovering = true;
                const clampedDistSq = Math.min(1.0, distSq);
                const dz = Math.sqrt(Math.max(0, 1.0 - clampedDistSq));
                const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;

                this.pointerNorm = {
                    x: dx / len,
                    y: dy / len,
                    z: dz / len,
                    active: true
                };

                // Periodically emit trailing harmonic ripples while hovering across the mesh
                if (this.time - this.lastRippleSpawn > 0.35) {
                    this.triggerWaveAt(this.pointerNorm.x, this.pointerNorm.y, this.pointerNorm.z, 0.85);
                    this.lastRippleSpawn = this.time;
                }
            } else {
                this.isHovering = false;
                this.pointerNorm.active = false;
            }
        }

        _handlePointerDown(e) {
            this.isDragging = true;
            this.canvas.style.cursor = 'grabbing';
            this.lastX = e.clientX;
            this.lastY = e.clientY;
            this.velX = 0;
            this.velY = 0;

            this._updatePointer3D(e.clientX, e.clientY);
            if (this.pointerNorm.active) {
                this.triggerWaveAt(this.pointerNorm.x, this.pointerNorm.y, this.pointerNorm.z, 1.4);
            }
        }

        _handlePointerMove(e) {
            this._updatePointer3D(e.clientX, e.clientY);

            if (!this.isDragging) return;
            const deltaX = e.clientX - this.lastX;
            const deltaY = e.clientY - this.lastY;

            this.velX = deltaX * 0.005;
            this.velY = deltaY * 0.005;

            this.config.rotY += this.velX;
            this.config.rotX += this.velY;

            this.lastX = e.clientX;
            this.lastY = e.clientY;
        }

        _handlePointerUp() {
            this.isDragging = false;
            if (this.config.interactive && this.canvas) {
                this.canvas.style.cursor = 'grab';
            }
        }

        _handlePointerLeave() {
            this.isHovering = false;
            this.pointerNorm.active = false;
        }

        _handleTouchStart(e) {
            if (e.touches.length === 1) {
                const t = e.touches[0];
                this._handlePointerDown({ clientX: t.clientX, clientY: t.clientY });
            }
        }

        _handleTouchMove(e) {
            if (e.touches.length === 1) {
                const t = e.touches[0];
                this._handlePointerMove({ clientX: t.clientX, clientY: t.clientY });
            }
        }

        /**
         * Spectral Cyan -> Electric Violet/Magenta -> Warm Amber rim color mapping
         */
        _getGradientColor(nx, ny, nz, alpha) {
            const t = Math.max(0, Math.min(1, (nx + 1) * 0.5));
            const rimWarmth = Math.max(0, nx * 0.7 - ny * 0.5) * (1 - Math.abs(nz) * 0.5);

            let r, g, b;

            if (t < 0.45) {
                const localT = t / 0.45;
                r = Math.round(34 + (99 - 34) * localT);
                g = Math.round(211 + (102 - 211) * localT);
                b = Math.round(238 + (241 - 238) * localT);
            } else {
                const localT = (t - 0.45) / 0.55;
                r = Math.round(99 + (217 - 99) * localT);
                g = Math.round(102 + (70 - 102) * localT);
                b = Math.round(241 + (239 - 241) * localT);
            }

            if (rimWarmth > 0.25) {
                const w = Math.min(1, (rimWarmth - 0.25) * 1.4);
                r = Math.round(r + (251 - r) * w * 0.65);
                g = Math.round(g + (191 - g) * w * 0.55);
                b = Math.round(b + (146 - b) * w * 0.35);
            }

            return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        }

        /**
         * 3D Euler Rotation
         */
        _rotatePoint(x, y, z, rx, ry, rz) {
            const y1 = y * Math.cos(rx) - z * Math.sin(rx);
            const z1 = y * Math.sin(rx) + z * Math.cos(rx);

            const x2 = x * Math.cos(ry) + z1 * Math.sin(ry);
            const z2 = -x * Math.sin(ry) + z1 * Math.cos(ry);

            const x3 = x2 * Math.cos(rz) - y1 * Math.sin(rz);
            const y3 = x2 * Math.sin(rz) + y1 * Math.cos(rz);

            // Rotation about Z does not change depth, so the final z is z2.
            return { x: x3, y: y3, z: z2 };
        }

        /**
         * Main Animation & Render Frame
         */
        render() {
            if (this.isDestroyed) return;

            const ctx = this.ctx;
            this.time += 0.025;

            // Smoothly interpolate hover wave intensity
            const targetHover = this.isHovering ? 1.0 : 0.0;
            this.hoverIntensity += (targetHover - this.hoverIntensity) * 0.08;

            // Prune expired ripples (each lasts ~2.4 time units)
            this.ripples = this.ripples.filter(r => (this.time - r.birth) < 2.6);

            // Apply auto-rotation and drag inertia
            if (!this.isDragging) {
                this.config.rotY += this.config.autoRotateSpeed + this.velX;
                this.config.rotX += this.velY;
                this.velX *= 0.94;
                this.velY *= 0.94;
            }

            // Clear or fill background
            ctx.globalCompositeOperation = 'source-over';
            if (this.config.backgroundColor) {
                ctx.fillStyle = this.config.backgroundColor;
                ctx.fillRect(0, 0, this.width, this.height);
            } else {
                ctx.clearRect(0, 0, this.width, this.height);
            }

            // Ambient soft core glow
            const ambientGlow = ctx.createRadialGradient(
                this.centerX, this.centerY, this.sphereRadius * 0.2,
                this.centerX, this.centerY, this.sphereRadius * 1.25
            );
            ambientGlow.addColorStop(0, 'rgba(99, 102, 241, 0.12)');
            ambientGlow.addColorStop(0.5, 'rgba(168, 85, 247, 0.05)');
            ambientGlow.addColorStop(1, 'rgba(22, 28, 34, 0)');
            ctx.fillStyle = ambientGlow;
            ctx.beginPath();
            ctx.arc(this.centerX, this.centerY, this.sphereRadius * 1.25, 0, Math.PI * 2);
            ctx.fill();

            // Additive blending for optical moiré weave
            ctx.globalCompositeOperation = 'lighter';

            const latCount = this.config.latBands;
            const lonCount = this.config.lonBands;
            const vertices = [];

            // Calculate ambient harmonic wave amplitude
            let ambientWave = this.config.baseWaveAmplitude;
            if (this.config.audioSimActive) {
                const beat = Math.sin(this.time * 2.2) * 0.5 + 0.5;
                const treble = Math.cos(this.time * 5.7) * 0.5 + 0.5;
                ambientWave += (beat * 0.045 + treble * 0.025);
            }

            // 1. Compute 3D Mesh Vertices & Interactive Hover Wave Displacements
            for (let i = 0; i <= latCount; i++) {
                const row = [];
                const theta = (i / latCount) * Math.PI;
                const sinTheta = Math.sin(theta);
                const cosTheta = Math.cos(theta);

                for (let j = 0; j <= lonCount; j++) {
                    const phi = (j / lonCount) * Math.PI * 2;
                    const ux = sinTheta * Math.cos(phi);
                    const uy = cosTheta;
                    const uz = sinTheta * Math.sin(phi);

                    // Rotate base unit sphere point first so hover ripples align with screen-space cursor
                    const rot = this._rotatePoint(ux, uy, uz, this.config.rotX, this.config.rotY, this.config.rotZ);

                    let radialOffset = 0;

                    // Base harmonic moiré wave
                    if (ambientWave > 0.0005) {
                        radialOffset += Math.sin(theta * 6 + this.time) * Math.cos(phi * 6 - this.time * 0.8) * ambientWave;
                    }

                    // Continuous interactive cursor proximity wave
                    if (this.hoverIntensity > 0.005) {
                        const dx = rot.x - this.pointerNorm.x;
                        const dy = rot.y - this.pointerNorm.y;
                        const dz = rot.z - this.pointerNorm.z;
                        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

                        if (dist < this.config.hoverRadius * 1.6) {
                            const falloff = Math.exp(-(dist * dist) / (this.config.hoverRadius * 0.45));
                            const hoverWave = Math.sin(dist * 18 - this.time * 4.5) * falloff;
                            radialOffset += hoverWave * this.config.hoverWaveStrength * this.hoverIntensity;
                        }
                    }

                    // Expanding shockwave ripples triggered by hovering movement & clicks
                    for (let r = 0; r < this.ripples.length; r++) {
                        const rip = this.ripples[r];
                        const age = this.time - rip.birth;
                        const waveFront = age * 0.85;
                        const dx = rot.x - rip.nx;
                        const dy = rot.y - rip.ny;
                        const dz = rot.z - rip.nz;
                        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

                        const band = Math.abs(dist - waveFront);
                        if (band < 0.35) {
                            const envelope = Math.cos((band / 0.35) * (Math.PI * 0.5));
                            const decay = Math.max(0, 1 - age / 2.6);
                            radialOffset += Math.sin(band * 24) * envelope * decay * rip.strength * 0.065;
                        }
                    }

                    const rScale = 1 + radialOffset;
                    const wx = rot.x * rScale;
                    const wy = rot.y * rScale;
                    const wz = rot.z * rScale;

                    // Perspective projection
                    const fov = 3.2;
                    const scale = fov / (fov - wz);
                    const px = this.centerX + wx * this.sphereRadius * scale;
                    const py = this.centerY + wy * this.sphereRadius * scale;

                    row.push({
                        px,
                        py,
                        nx: rot.x,
                        ny: rot.y,
                        nz: rot.z,
                        energy: Math.min(1, Math.abs(radialOffset) * 14)
                    });
                }
                vertices.push(row);
            }

            // 2. Render Latitude Rings & Longitude Meridians
            ctx.lineWidth = 0.65;

            for (let i = 1; i < latCount; i++) {
                for (let j = 0; j < lonCount; j++) {
                    const p1 = vertices[i][j];
                    const p2 = vertices[i][j + 1];

                    const avgZ = (p1.nz + p2.nz) * 0.5;
                    const rimBoost = Math.pow(1 - Math.abs(avgZ), 2.2) * 0.35;
                    const waveGlow = ((p1.energy + p2.energy) * 0.5) * 0.25;
                    const depthAlpha = avgZ > 0
                        ? 0.14 + avgZ * 0.24 + rimBoost + waveGlow
                        : 0.04 + (avgZ + 1) * 0.08 + rimBoost * 0.4;

                    ctx.strokeStyle = this._getGradientColor(
                        (p1.nx + p2.nx) * 0.5,
                        (p1.ny + p2.ny) * 0.5,
                        avgZ,
                        Math.min(0.95, depthAlpha)
                    );

                    ctx.beginPath();
                    ctx.moveTo(p1.px, p1.py);
                    ctx.lineTo(p2.px, p2.py);
                    ctx.stroke();
                }
            }

            for (let j = 0; j < lonCount; j++) {
                for (let i = 0; i < latCount; i++) {
                    const p1 = vertices[i][j];
                    const p2 = vertices[i + 1][j];

                    const avgZ = (p1.nz + p2.nz) * 0.5;
                    const rimBoost = Math.pow(1 - Math.abs(avgZ), 2.2) * 0.35;
                    const waveGlow = ((p1.energy + p2.energy) * 0.5) * 0.25;
                    const depthAlpha = avgZ > 0
                        ? 0.14 + avgZ * 0.24 + rimBoost + waveGlow
                        : 0.04 + (avgZ + 1) * 0.08 + rimBoost * 0.4;

                    ctx.strokeStyle = this._getGradientColor(
                        (p1.nx + p2.nx) * 0.5,
                        (p1.ny + p2.ny) * 0.5,
                        avgZ,
                        Math.min(0.95, depthAlpha)
                    );

                    ctx.beginPath();
                    ctx.moveTo(p1.px, p1.py);
                    ctx.lineTo(p2.px, p2.py);
                    ctx.stroke();
                }
            }

            // 3. Render Luminous Intersection Nodes
            for (let i = 1; i < latCount; i++) {
                for (let j = 0; j < lonCount; j++) {
                    const p = vertices[i][j];
                    if (p.nz > -0.15) {
                        const nodeAlpha = Math.min(1, Math.max(0, (p.nz + 0.15) * 0.48 + p.energy * 0.35));
                        ctx.fillStyle = this._getGradientColor(p.nx, p.ny, p.nz, nodeAlpha);
                        const size = 1.4 + p.energy * 0.8;
                        ctx.fillRect(p.px - size * 0.5, p.py - size * 0.5, size, size);
                    }
                }
            }

            // 4. Outer Spectral Rim Halo
            ctx.globalCompositeOperation = 'screen';
            const rimGrad = ctx.createLinearGradient(
                this.centerX - this.sphereRadius, this.centerY,
                this.centerX + this.sphereRadius, this.centerY - this.sphereRadius * 0.4
            );
            rimGrad.addColorStop(0, 'rgba(34, 211, 238, 0.45)');
            rimGrad.addColorStop(0.5, 'rgba(139, 92, 246, 0.25)');
            rimGrad.addColorStop(0.85, 'rgba(217, 70, 239, 0.45)');
            rimGrad.addColorStop(1, 'rgba(251, 191, 146, 0.55)');

            ctx.strokeStyle = rimGrad;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(this.centerX, this.centerY, this.sphereRadius * 1.002, 0, Math.PI * 2);
            ctx.stroke();

            this.rafId = requestAnimationFrame(this._loop);
        }

        /**
         * Cleanly stops animation and removes event listeners
         */
        destroy() {
            this.isDestroyed = true;
            if (this.rafId) cancelAnimationFrame(this.rafId);
            window.removeEventListener('resize', this._onResize);
            this.canvas.removeEventListener('mousedown', this._onMouseDown);
            (this.config.globalHover ? window : this.canvas).removeEventListener('mousemove', this._onMouseMove);
            this.canvas.removeEventListener('mouseleave', this._onMouseLeave);
            window.removeEventListener('mouseup', this._onMouseUp);
            this.canvas.removeEventListener('touchstart', this._onTouchStart);
            this.canvas.removeEventListener('touchmove', this._onTouchMove);
            window.removeEventListener('touchend', this._onTouchEnd);
            if (this._createdCanvas && this.canvas.parentElement) {
                this.canvas.parentElement.removeChild(this.canvas);
            }
        }
    }

    return HarmonicSphere;
}));
