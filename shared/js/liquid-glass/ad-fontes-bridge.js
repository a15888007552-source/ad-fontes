import { drawAround, drawDom } from './dom-snapshot.js';
import { DESIGN_HEIGHT, PULL, SPRINGS, TEMPO_CSS, clamp, cohesionSoftness, getGlassEngine, lerp, mixRgb, rgbCss, stepSpring, surfaceColorOf } from './engine.js';
import { sweepFrom, sweepPage, warmSweep } from './glass-sweep.js';
const PRESS_SCALE = 1.055;
const HOVER_SCALE = 1.028;
const HOVER_GROW = 0.065;
const MAX_GROW_PX = 4;
const GLASS_BASE_CSS = `
${TEMPO_CSS}
@layer components{:where([data-glass-host]){position:relative;isolation:isolate}}
[data-glass-host]{-webkit-tap-highlight-color:transparent}
[data-glass-host][data-glass-ready]{background:transparent!important;border-color:transparent!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important}
canvas[data-glass-canvas]{position:absolute;pointer-events:none;z-index:-1}
`;
function injectBaseCss() {
    if (document.getElementById('af-liquid-glass-base-css')) return;
    const st = document.createElement('style');
    st.id = 'af-liquid-glass-base-css';
    st.textContent = GLASS_BASE_CSS;
    document.head.appendChild(st);
}
function cssVar(name, fallback) {
    const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return val || fallback;
}
export function mountGlass(host, opts = {}) {
    const engine = getGlassEngine();
    if (!engine) return null;
    injectBaseCss();
    const material = opts.material ?? 'clear';
    const clear = material === 'clear';
    const swell = opts.swell ?? true;
    const pull = opts.pull ?? true;
    const tint = opts.tint ?? (clear ? 0.08 : 0);
    const blur = opts.blur ?? 0;
    const live = opts.live ?? false;
    let optics = opts.optics ?? {};
    const pos = getComputedStyle(host).position;
    if (pos === 'static') host.style.position = 'relative';
    host.setAttribute('data-glass-host', '');
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.setAttribute('data-glass-canvas', '');
    host.insertBefore(canvas, host.firstChild);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        canvas.remove();
        return null;
    }
    let w = 0;
    let h = 0;
    let corner = null;
    let corners = null;
    let surface = [
        0.96,
        0.94,
        0.9
    ];
    let color = [
        [
            1,
            1,
            1
        ],
        [
            1,
            1,
            1
        ]
    ];
    let border = null;
    let borderAlpha = 1;
    let outline = null;
    let darkGlass = false;
    let colorT = 1;
    let sampled = false;
    let pressed = false;
    let hovered = false;
    let ready = false;
    const page = {
        canvas: document.createElement('canvas'),
        ctx: null,
        key: '',
        at: 0,
        stale: true,
        fill: '',
        size: '',
        lx: 0,
        ly: 0,
        sx: 0,
        sy: 0,
        read: '',
        timer: 0,
        near: undefined
    };
    const press = {
        x: 0,
        v: 0
    };
    const growX = {
        x: 0,
        v: 0
    };
    const growY = {
        x: 0,
        v: 0
    };
    const scale = {
        x: 1,
        v: 0
    };
    let unstretched = '';
    let unstretchedAt = '';
    const maxScale = ()=>1 + 2 * MAX_GROW_PX / Math.max(w, 1);
    const view = {
        canvas,
        ctx,
        dirty: true,
        visible: true,
        button: swell,
        pull: pull && swell,
        grow: 1,
        step: (dt, still)=>{
            if (still) {
                press.x = growX.x = growY.x = press.v = growX.v = growY.v = 0;
                scale.x = 1;
                view.grow = 1;
                if (colorT !== 1) view.dirty = true;
                colorT = 1;
                return false;
            }
            const hov = hovered ? 1 : 0;
            const down = pressed || swell && view.held === true;
            const target = down ? Math.min(PRESS_SCALE, maxScale()) : hov ? Math.min(HOVER_SCALE, maxScale()) : 1;
            const a = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt);
            const b = stepSpring(growX, hov, SPRINGS.hoverX, dt);
            const c = stepSpring(growY, hov, SPRINGS.hoverY, dt);
            const d = stepSpring(scale, target, SPRINGS.press, dt);
            view.grow = scale.x;
            const fading = 1 - colorT > 0.004;
            colorT = fading ? colorT + (1 - colorT) * Math.min(1, dt * 14) : 1;
            return a || b || c || d || fading || clear && live && view.visible;
        },
        lens: (refresh)=>{
            if (refresh) {
                w = host.offsetWidth;
                h = host.offsetHeight;
                const st = getComputedStyle(host);
                const pxOf = (r)=>r.endsWith('%') ? Math.min(w, h) * parseFloat(r) / 100 : parseFloat(r) || 0;
                const px = pxOf(st.borderTopLeftRadius);
                corner = px >= Math.min(w, h) / 2 - 0.5 ? null : px;
                const four = [
                    px,
                    pxOf(st.borderTopRightRadius),
                    pxOf(st.borderBottomRightRadius),
                    pxOf(st.borderBottomLeftRadius)
                ];
                corners = corner !== null && four.some((r)=>Math.abs(r - px) > 0.01) ? four : null;
                const s = engine.resolveColor(surfaceColorOf(host.parentElement));
                surface = [
                    s[0],
                    s[1],
                    s[2]
                ];
                if (clear) {
                    const o = optics;
                    const lum = 0.2126 * surface[0] + 0.7152 * surface[1] + 0.0722 * surface[2];
                    const isDarkPage = lum <= 0.5;
                    const custom = (isDarkPage ? o?.dark?.tintColor : o?.tintColor) || o?.tintColor || '';
                    const t = custom ? engine.resolveColor(custom) : null;
                    const tc = t ? [
                        t[0],
                        t[1],
                        t[2]
                    ] : isDarkPage ? [
                        0.11,
                        0.09,
                        0.07
                    ] : [
                        0.97,
                        0.95,
                        0.91
                    ];
                    const tone = 0.2126 * tc[0] + 0.7152 * tc[1] + 0.0722 * tc[2] > 0.5 ? 'light' : 'dark';
                    if (host.dataset.glassTone !== tone) host.dataset.glassTone = tone;
                    darkGlass = isDarkPage;
                    color = [
                        tc,
                        tc
                    ];
                    const line = darkGlass ? {
                        ...o,
                        ...o?.dark
                    } : o;
                    const activeBorderCol = hovered && opts.hoverBorderColor ? cssVar(opts.hoverBorderColor, opts.hoverBorderColor) : line?.borderColor;
                    const bc = activeBorderCol && (line.borderAlpha ?? 0) > 0 ? engine.resolveColor(activeBorderCol) : null;
                    border = bc ? [
                        [
                            bc[0],
                            bc[1],
                            bc[2]
                        ],
                        [
                            bc[0],
                            bc[1],
                            bc[2]
                        ]
                    ] : null;
                    borderAlpha = bc ? clamp((line?.borderAlpha ?? 0) * bc[3]) : 1;
                    const oc = (line?.outlineAlpha ?? 0) > 0 ? engine.resolveColor(line?.outlineColor || '#000000') : null;
                    outline = oc ? {
                        color: [
                            oc[0],
                            oc[1],
                            oc[2]
                        ],
                        alpha: clamp((line?.outlineAlpha ?? 0) * oc[3])
                    } : null;
                    colorT = 1;
                    sampled = true;
                } else {
                    const had = 'glassReady' in host.dataset;
                    const prevTr = host.style.transition;
                    host.style.transition = 'none';
                    if (had) delete host.dataset.glassReady;
                    const st2 = getComputedStyle(host);
                    const fill = engine.resolveColor(st2.backgroundColor);
                    const bc = engine.resolveColor(st2.borderTopColor);
                    const bw = st2.borderTopStyle === 'solid' ? parseFloat(st2.borderTopWidth) || 0 : 0;
                    if (had) {
                        host.dataset.glassReady = '';
                        void getComputedStyle(host).backgroundColor;
                    }
                    host.style.transition = prevTr;
                    const next = mixRgb(surface, [
                        fill[0],
                        fill[1],
                        fill[2]
                    ], Math.max(fill[3], 0.92));
                    const nextBorder = bw > 0 && bc[3] > 0.02 ? mixRgb(next, [
                        bc[0],
                        bc[1],
                        bc[2]
                    ], bc[3]) : null;
                    const now = sampled ? mixRgb(color[0], color[1], colorT) : next;
                    const nowB = sampled && border ? mixRgb(border[0], border[1], colorT) : nextBorder ?? next;
                    const changed = sampled && now.some((v, i)=>Math.abs(v - next[i]) > 0.004);
                    color = [
                        now,
                        next
                    ];
                    border = nextBorder ? [
                        nowB,
                        nextBorder
                    ] : null;
                    colorT = changed ? 0 : 1;
                    sampled = true;
                    if (changed) engine.wake();
                }
            }
            if (w < 2 || h < 2) return null;
            const p = clamp(press.x, -0.12, 1.15);
            const s = Math.max(0.5, scale.x);
            const k = lerp(1, Math.min(PRESS_SCALE, maxScale()), p) / s;
            const grow = h * HOVER_GROW / s;
            const sh = Math.max(1, h);
            const hy = h / 2 * k + grow * growY.x;
            const reach = w / 2 * k + grow * growX.x;
            const px = view.pulled?.sx ?? 1;
            const py = view.pulled?.sy ?? 1;
            const most = px === 1 && py === 1 ? 0 : Math.max(w, h) <= PULL.smallUntil ? PULL.smallStretchMax : PULL.stretchMax;
            const melt = swell ? Math.ceil(cohesionSoftness(h) / 4) + 3 : 0;
            const o = optics;
            const cast = (o?.shadow ?? 1) > 0;
            const softly = (swell ? 34 : 20) * Math.max(0.05, o?.shadowSoftness ?? 1) * 1.5;
            const below = ((swell ? 22 : 11) * Math.max(0, o?.shadowOffset ?? 1) * 1.6 + softly) / DESIGN_HEIGHT;
            const padX = Math.max(8, Math.ceil(reach * (1 + most) - w / 2 + 2), melt);
            const padTop = Math.max(10, Math.ceil(hy * (1 + most) - h / 2 + 2), melt);
            const padBottom = Math.max(!cast ? padTop : Math.round(sh * Math.max(0.8, below + 0.08) + 4), 10);
            const origin = `${padX + w / 2}px ${padTop + h / 2}px`;
            const undo = px === 1 && py === 1 ? '' : `${(1 / px).toFixed(6)} ${(1 / py).toFixed(6)}`;
            if (undo !== unstretched || undo && origin !== unstretchedAt) {
                canvas.style.transformOrigin = unstretchedAt = origin;
                canvas.style.scale = unstretched = undo;
            }
            const rect = host.getBoundingClientRect();
            const pc = clamp(press.x);
            const unit = sh / DESIGN_HEIGHT;
            const bevel = lerp(DESIGN_HEIGHT * 0.38, 56, pc);
            const radius = corner === null ? 999 : corner * (hy / (h / 2));
            const each = corners ? corners.map((r)=>r * (hy / (h / 2))) : undefined;
            const strength = Math.max(clamp(o?.light ?? 0.85, 0, 3), 1e-4);
            return {
                left: -padX - host.clientLeft,
                top: -padTop - host.clientTop,
                width: w + 2 * padX,
                height: h + padTop + padBottom,
                unit,
                cx: padX + w / 2,
                cy: padTop + h / 2,
                hx: (w / 2 * k + grow * growX.x) * px,
                hy: hy * py,
                radius,
                corners: each,
                bodyX: 0,
                bevel: (corner === null ? bevel : Math.min(bevel, radius / unit * 1.2)) * Math.max(0.05, o?.bevel ?? 1),
                band: corner === null ? undefined : bevel * 0.35 * Math.max(0.05, o?.bendDepth ?? 1),
                shadow: 0.12 * lerp(0.55, 1, pc) * Math.max(0, o?.shadow ?? 1) / strength,
                shadowSoftness: 34 * lerp(0.6, 1, pc) * Math.max(0.05, o?.shadowSoftness ?? 1),
                shadowOffset: 22 * lerp(0.5, 1, pc) * Math.max(0, o?.shadowOffset ?? 1),
                shadowFlush: o?.shadowFlush,
                strength,
                tune: o && {
                    rim: o.rim,
                    rimWidth: o.rimWidth,
                    fresnel: o.fresnel,
                    inner: o.inner,
                    reflection: o.reflection,
                    caustic: o.caustic,
                    mirror: o.mirror,
                    bendCurve: o.bendCurve,
                    bendDepth: o.bendDepth,
                    saturation: o.saturation,
                    frostEdge: o.frostEdge
                },
                color: mixRgb(color[0], color[1], colorT),
                border: border ? mixRgb(border[0], border[1], colorT) : undefined,
                borderAlpha: clear ? borderAlpha : undefined,
                borderWidth: clear ? o?.borderWidth : undefined,
                outline: clear && outline ? {
                    ...outline,
                    width: Math.max(0, o?.outlineWidth ?? 1)
                } : undefined,
                surface,
                edgeClear: 0.2,
                cursorLight: o?.cursorLight ?? true,
                pointerLight: true,
                reflection: !clear ? undefined : {
                    height: sh,
                    live,
                    paint: (around, reachPx)=>{
                        const r = host.getBoundingClientRect();
                        const box = {
                            left: r.left + (r.width - w) / 2 - padX,
                            top: r.top + (r.height - h) / 2 - padTop,
                            width: w + 2 * padX,
                            height: h + padTop + padBottom
                        };
                        drawAround(around, document.body, box, reachPx, {
                            skip: (el)=>el === host || el.hasAttribute('data-glass-skip'),
                            onStale: ()=>{
                                page.stale = true;
                                view.dirty = true;
                                engine.wake();
                            }
                        });
                    }
                },
                refraction: !clear ? undefined : {
                    paint: (back)=>{
                        back.translate(padX, padTop);
                        const fill = rgbCss(surface);
                        const recoloured = fill !== page.fill;
                        page.fill = fill;
                        back.fillStyle = fill;
                        back.fillRect(-padX, -padTop, w + 2 * padX, h + padTop + padBottom);
                        const r = host.getBoundingClientRect();
                        const lx = r.left + (r.width - w) / 2;
                        const ly = r.top + (r.height - h) / 2;
                        const target = back.canvas;
                        const key = `${target.width}:${target.height}:${Math.round(lx * 2)}:${Math.round(ly * 2)}:${Math.round(scrollX)}:${Math.round(scrollY)}`;
                        const now = performance.now();
                        if (!page.ctx) page.ctx = page.canvas.getContext('2d');
                        const region = {
                            left: lx - padX,
                            top: ly - padTop,
                            right: lx + w + padX,
                            bottom: ly + h + padBottom
                        };
                        const moved = key !== page.key;
                        const aged = now - page.at > (live ? 16 : 90);
                        const again = !!page.ctx && (page.stale || recoloured || moved || aged);
                        if (page.ctx && again) {
                            page.stale = false;
                            page.key = key;
                            page.at = now;
                            page.size = `${target.width}:${target.height}`;
                            page.lx = lx;
                            page.ly = ly;
                            page.sx = scrollX;
                            page.sy = scrollY;
                            if (page.canvas.width !== target.width || page.canvas.height !== target.height) {
                                page.canvas.width = target.width;
                                page.canvas.height = target.height;
                            }
                            const at = back.getTransform();
                            const pc2 = page.ctx;
                            pc2.setTransform(1, 0, 0, 1, 0, 0);
                            pc2.clearRect(0, 0, page.canvas.width, page.canvas.height);
                            pc2.setTransform(at.a, at.b, at.c, at.d, at.e, at.f);
                            drawDom(pc2, document.body, {
                                origin: {
                                    left: lx,
                                    top: ly
                                },
                                region,
                                pinnedIn: region,
                                skip: (el)=>el === host || el.hasAttribute('data-glass-skip') || !!view.near?.includes(el),
                                onStale: ()=>{
                                    page.stale = true;
                                    view.dirty = true;
                                    engine.wake();
                                }
                            });
                        }
                        back.save();
                        back.setTransform(1, 0, 0, 1, 0, 0);
                        back.drawImage(page.canvas, 0, 0);
                        back.restore();
                        const read = `${target.width}:${target.height}:${page.key}`;
                        const shifted = read !== page.read;
                        page.read = read;
                        return again || recoloured || shifted;
                    },
                    refract: lerp(42, 34, pc) * Math.max(0, o?.refraction ?? 1),
                    magnify: Math.max(0, o?.magnify ?? 0),
                    dispersion: Math.max(0, o?.dispersion ?? 0.12),
                    blurCenter: Math.max(0, o?.clearBlur ?? 0.25),
                    blurEdge: Math.max(0, o?.clearBlurEdge ?? 1.8),
                    frost: clamp(darkGlass ? o?.dark?.tint ?? tint : tint),
                    blur,
                    blurMix: o?.frostMix
                },
                screenX: rect.left + rect.width / 2,
                screenY: rect.top + rect.height / 2,
                scale: rect.width / Math.max(w * px, 1e-3)
            };
        },
        drawn: ()=>{
            if (ready) return;
            ready = true;
            host.dataset.glassReady = '';
        },
        lost: ()=>{
            delete host.dataset.glassReady;
            view.grow = 1;
        }
    };
    const refresh = (stale = false)=>{
        if (stale) page.stale = true;
        view.dirty = true;
        view.repaint = true;
        engine.wake();
    };
    const onDown = ()=>{
        if (!swell) return;
        pressed = true;
        engine.wake();
    };
    const onUp = ()=>{
        pressed = false;
        engine.wake();
    };
    const onEnter = (e)=>{
        if (!swell || e.pointerType !== 'mouse') return;
        hovered = true;
        refresh();
    };
    const onLeave = ()=>{
        pressed = false;
        hovered = false;
        refresh();
    };
    const onScroll = ()=>{
        page.stale = true;
        view.repaint = true;
        engine.wake();
    };
    host.addEventListener('pointerdown', onDown);
    host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onUp);
    host.addEventListener('pointerenter', onEnter);
    host.addEventListener('pointerleave', onLeave);
    if (clear) window.addEventListener('scroll', onScroll, {
        passive: true
    });
    const io = new IntersectionObserver(([entry])=>{
        view.visible = entry.isIntersecting;
        refresh();
    });
    io.observe(host);
    const ro = new ResizeObserver(()=>refresh(true));
    ro.observe(host);
    const childMo = new MutationObserver(()=>{
        if (!canvas.isConnected) {
            host.insertBefore(canvas, host.firstChild);
            refresh(true);
        }
    });
    childMo.observe(host, {
        childList: true
    });
    engine.add(view);
    return {
        host,
        refresh,
        setOptics: (next)=>{
            optics = next;
            refresh(true);
        },
        destroy: ()=>{
            engine.remove(view);
            clearTimeout(page.timer);
            io.disconnect();
            ro.disconnect();
            childMo.disconnect();
            host.removeEventListener('pointerdown', onDown);
            host.removeEventListener('pointerup', onUp);
            host.removeEventListener('pointercancel', onUp);
            host.removeEventListener('pointerenter', onEnter);
            host.removeEventListener('pointerleave', onLeave);
            if (clear) window.removeEventListener('scroll', onScroll);
            delete host.dataset.glassReady;
            delete host.dataset.glassTone;
            host.removeAttribute('data-glass-host');
            host.style.scale = '';
            host.style.translate = '';
            canvas.remove();
        }
    };
}
function makeCornerOptics() {
    return {
        tintColor: cssVar('--paper', '#f6f1e7'),
        borderColor: cssVar('--line', '#d9cfbe'),
        borderAlpha: 0.95,
        borderWidth: 1,
        refraction: 0.85,
        dispersion: 0.14,
        light: 0.72,
        shadow: 0.22,
        shadowSoftness: 0.7,
        shadowOffset: 0.45,
        clearBlur: 0.2,
        clearBlurEdge: 1.4,
        dark: {
            tint: 0.18,
            tintColor: '#1a1611',
            borderColor: '#40362a',
            borderAlpha: 0.95
        }
    };
}
function attachParchmentInkSoak() {
    document.querySelectorAll('.mods .mod').forEach((card)=>{
        if (card.querySelector('.af-scroll-soak')) return;
        const soak = document.createElement('span');
        soak.className = 'af-scroll-soak';
        soak.setAttribute('aria-hidden', 'true');
        card.insertBefore(soak, card.firstChild);
        const updatePoint = (e)=>{
            const r = card.getBoundingClientRect();
            if (!r.width || !r.height) return;
            const x = (e.clientX - r.left) / r.width * 100;
            const y = (e.clientY - r.top) / r.height * 100;
            card.style.setProperty('--af-mx', `${x.toFixed(1)}%`);
            card.style.setProperty('--af-my', `${y.toFixed(1)}%`);
        };
        card.addEventListener('pointerenter', updatePoint, {
            passive: true
        });
        card.addEventListener('pointermove', updatePoint, {
            passive: true
        });
        card.addEventListener('pointerdown', (e)=>{
            const r = card.getBoundingClientRect();
            const rip = document.createElement('span');
            rip.className = 'af-ink-ripple';
            rip.setAttribute('aria-hidden', 'true');
            rip.style.setProperty('--rx', `${Math.round(e.clientX - r.left)}px`);
            rip.style.setProperty('--ry', `${Math.round(e.clientY - r.top)}px`);
            card.appendChild(rip);
            rip.addEventListener('animationend', ()=>rip.remove(), {
                once: true
            });
        });
    });
}
function currentThemeIsDark() {
    const cur = document.documentElement.getAttribute('data-theme');
    if (cur === 'dark') return true;
    if (cur === 'light') return false;
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}
function bootAdFontesLiquidGlass() {
    document.body.classList.add('af-lg-scroll');
    attachParchmentInkSoak();
    const mounted = [];
    const cornerInstances = [];
    const mountedSet = new WeakSet();
    const mountControl = (el, opts, isCorner = false)=>{
        if (!el || mountedSet.has(el)) return;
        const inst = mountGlass(el, opts);
        if (!inst) return;
        mountedSet.add(el);
        mounted.push(inst);
        if (isCorner) cornerInstances.push(inst);
    };
    const cornerOpts = {
        material: 'clear',
        tint: 0.08,
        blur: 0,
        swell: true,
        pull: true,
        hoverBorderColor: '--rubric',
        optics: makeCornerOptics()
    };
    mountControl(document.querySelector('.auth-corner'), cornerOpts, true);
    const toggleBtn = document.getElementById('toggle');
    mountControl(toggleBtn, cornerOpts, true);
    const tryMountAssistant = ()=>{
        const fab = document.querySelector('.af-assistant-launcher');
        if (fab && !mountedSet.has(fab)) {
            mountControl(fab, {
                material: 'tinted',
                swell: true,
                pull: true,
                optics: {
                    light: 1.05,
                    caustic: 1.2,
                    refraction: 1.1,
                    shadow: 0.75
                }
            });
        }
    };
    tryMountAssistant();
    setTimeout(tryMountAssistant, 250);
    const domObs = new MutationObserver(tryMountAssistant);
    domObs.observe(document.body, {
        childList: true,
        subtree: true
    });
    if (toggleBtn) {
        let stopWarm = null;
        toggleBtn.addEventListener('pointerenter', ()=>{
            if (!stopWarm) stopWarm = warmSweep(toggleBtn, 'center');
        }, {
            once: true,
            passive: true
        });
        toggleBtn.addEventListener('click', (e)=>{
            const nextDark = !currentThemeIsDark();
            const colors = nextDark ? [
                '#16130f',
                '#8c2b1f',
                '#b38936',
                '#e9e2d4'
            ] : [
                '#5c1b13',
                '#8c2b1f',
                '#c9a54e',
                '#fbf8f1'
            ];
            const started = sweepPage({
                ...sweepFrom(toggleBtn, 'center'),
                from: 'center',
                colors,
                work: Promise.resolve(),
                change: ()=>{
                    document.documentElement.setAttribute('data-theme', nextDark ? 'dark' : 'light');
                    const nextCornerOptics = makeCornerOptics();
                    for (const c of cornerInstances)c.setOptics(nextCornerOptics);
                    for (const m of mounted)m.refresh(true);
                },
                tune: {
                    gather: 140,
                    hold: 0.35,
                    strike: 0.65,
                    snap: 320,
                    letGo: 320,
                    release: 720,
                    dusk: 0.04,
                    wave: {
                        anticipation: 0.08,
                        travel: 0.92,
                        linger: 0.25,
                        rimFade: 0.35,
                        pull: 0.2,
                        inhale: 0.08,
                        gatherGlow: 0.2,
                        gatherDots: 0,
                        amplitude: 16,
                        lensWidth: 88,
                        aberration: 3.2,
                        swell: 0.36,
                        blur: 5,
                        blurAhead: 0.15,
                        blurBehind: 0.35,
                        lead: 0.35,
                        tail: 0.6,
                        strength: 0.72,
                        rimWidth: 32,
                        rimStrength: 0.26,
                        rimSoftness: 1.4,
                        hairlineWidth: 1.0,
                        hairlineOpacity: 0.42,
                        hairlineWhite: 0.32,
                        particleCount: 16,
                        particleSize: 2.0,
                        particleReach: 80
                    }
                }
            });
            if (started) {
                e.stopImmediatePropagation();
            }
        }, {
            capture: true
        });
    }
    const themeObs = new MutationObserver(()=>{
        requestAnimationFrame(()=>{
            const nextCornerOptics = makeCornerOptics();
            for (const c of cornerInstances)c.setOptics(nextCornerOptics);
            for (const m of mounted)m.refresh(true);
        });
    });
    themeObs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: [
            'data-theme'
        ]
    });
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootAdFontesLiquidGlass, {
        once: true
    });
} else {
    bootAdFontesLiquidGlass();
}
