// Talking photos in the morning meeting (owner-approved 2026-12-20): draws a teammate's photo with the mouth opened by
// `open` (0 closed … 1 wide), its width changed by `wide` (1 = as in the photo) and the eyelids lowered by `blink`
// (0 open … 1 shut), by bending the photo around the marks in ./talkingFaces. Runs in the browser's graphics (WebGL);
// returns null when the browser can't, and the caller keeps the still photo.
import type { FaceMarks } from "./talkingFaces";

const VERTEX = `attribute vec2 a; varying vec2 vP; uniform vec2 uSize;
void main(){ vP = vec2((a.x*0.5+0.5)*uSize.x, (0.5-a.y*0.5)*uSize.y); gl_Position = vec4(a,0.0,1.0); }`;

const FRAGMENT = `precision highp float;
uniform sampler2D uImg; uniform vec2 uSize;
uniform vec2 uM; uniform float uAng; uniform float uW; uniform float uSmile; uniform float uChin; uniform float uNose;
uniform vec4 uE1; uniform vec4 uE2;
uniform float uOpen; uniform float uWide; uniform float uBlink;
varying vec2 vP;
vec2 rot(vec2 v, float a){ float c=cos(a), s=sin(a); return vec2(c*v.x - s*v.y, s*v.x + c*v.y); }
vec4 tex(vec2 p){ return texture2D(uImg, clamp(p, vec2(0.5), uSize - 0.5) / uSize); }
vec2 blinkEye(vec2 p, vec4 E){
  vec2 l = rot(p - E.xy, -uAng);
  float a = E.z * 1.12, b = E.w;
  float ell = sqrt(max(0.0, 1.0 - (l.x/a)*(l.x/a)));
  float top = -b * ell;
  float S = uBlink * 2.05 * b * ell;
  if (S > 0.01 && l.y < top + S && l.y > top - 0.9*b) {
    float ramp = smoothstep(top - 0.9*b, top - 0.2*b, l.y);
    l.y = max(l.y - S * ramp, top - 1.45*b - (l.y - top) * 0.15);
    return E.xy + rot(l, uAng);
  }
  return p;
}
void main(){
  vec2 p = vP;
  p = blinkEye(p, uE1);
  p = blinkEye(p, uE2);
  float W = uW;
  vec2 l = rot(p - uM, -uAng);
  float seam = -uSmile * (l.x/W)*(l.x/W);
  float vv0 = l.y - seam;
  float region = (1.0 - smoothstep(W*0.95, W*1.7, abs(l.x))) * (1.0 - smoothstep(0.3*uChin, 0.6*uChin, abs(vv0)));
  float u = l.x / mix(1.0, uWide, region);
  seam = -uSmile * (u/W)*(u/W);
  float vv = l.y - seam;
  float Wm = W * 0.95;
  float shape = pow(max(0.0, 1.0 - (u/Wm)*(u/Wm)), 0.75);
  float O = uOpen * 0.32 * W;
  float dUp = 0.27 * O * shape;
  float dLo = 0.73 * O * shape;
  float sv;
  if (vv >= dLo) sv = vv - dLo * (1.0 - smoothstep(0.28*uChin, uChin, vv));
  else if (vv <= -dUp) sv = vv + dUp * (1.0 - smoothstep(0.25*uNose, 1.1*uNose, -vv));
  else sv = 0.0;
  vec4 col = tex(uM + rot(vec2(u, seam + sv), uAng));
  float gap = dUp + dLo;
  if (gap > 0.25) {
    float inside = min(vv + dUp, dLo - vv);
    float m = smoothstep(-0.6, 0.9, inside) * smoothstep(0.25, 1.6, gap);
    float t = clamp((vv + dUp) / max(gap, 0.001), 0.0, 1.0);
    vec3 dark = mix(vec3(0.20,0.06,0.06), vec3(0.11,0.03,0.03), smoothstep(0.0, 0.6, t));
    float teethH = min(0.34, (0.077 * W) / max(gap, 0.001));
    float teeth = (1.0 - smoothstep(teethH - 0.06, teethH + 0.04, t)) * (1.0 - smoothstep(Wm*0.45, Wm*0.72, abs(u)));
    vec3 tooth = mix(vec3(0.95,0.92,0.88), vec3(0.80,0.76,0.72), smoothstep(Wm*0.25, Wm*0.7, abs(u)));
    float tongue = smoothstep(0.62, 0.92, t) * (1.0 - smoothstep(Wm*0.35, Wm*0.7, abs(u))) * smoothstep(0.1*W, 0.2*W, gap);
    vec3 ic = mix(dark, tooth, teeth);
    ic = mix(ic, vec3(0.50,0.20,0.20), tongue * 0.75);
    ic *= mix(0.75, 1.0, smoothstep(0.0, 2.2, inside));
    col.rgb = mix(col.rgb, ic, m);
  }
  gl_FragColor = vec4(col.rgb, 1.0);
}`;

export type TalkingRenderer = { draw: (open: number, wide: number, blink: number) => void; dispose: () => void };

export function createTalkingRenderer(canvas: HTMLCanvasElement, image: HTMLImageElement, marks: FaceMarks): TalkingRenderer | null {
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height) return null;
  let gl: WebGLRenderingContext | null = null;
  try { gl = canvas.getContext("webgl", { premultipliedAlpha: false, antialias: false }); } catch { gl = null; }
  if (!gl) return null;
  const g = gl;
  const compile = (type: number, source: string) => {
    const shader = g.createShader(type);
    if (!shader) return null;
    g.shaderSource(shader, source);
    g.compileShader(shader);
    return g.getShaderParameter(shader, g.COMPILE_STATUS) ? shader : null;
  };
  const vs = compile(g.VERTEX_SHADER, VERTEX), fs = compile(g.FRAGMENT_SHADER, FRAGMENT);
  const program = g.createProgram();
  if (!vs || !fs || !program) return null;
  g.attachShader(program, vs); g.attachShader(program, fs); g.linkProgram(program);
  if (!g.getProgramParameter(program, g.LINK_STATUS)) return null;
  g.useProgram(program);
  canvas.width = width; canvas.height = height;
  g.viewport(0, 0, width, height);
  const buffer = g.createBuffer();
  g.bindBuffer(g.ARRAY_BUFFER, buffer);
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
  const at = g.getAttribLocation(program, "a");
  g.enableVertexAttribArray(at); g.vertexAttribPointer(at, 2, g.FLOAT, false, 0, 0);
  const texture = g.createTexture();
  g.bindTexture(g.TEXTURE_2D, texture);
  g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
  try { g.texImage2D(g.TEXTURE_2D, 0, g.RGB, g.RGB, g.UNSIGNED_BYTE, image); } catch { return null; }
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
  const loc = (name: string) => g.getUniformLocation(program, name);
  const w = width;
  g.uniform2f(loc("uSize"), width, height);
  g.uniform2f(loc("uM"), marks.x * width, marks.y * height);
  g.uniform1f(loc("uAng"), marks.ang);
  g.uniform1f(loc("uW"), marks.hw * w * 1.05);
  g.uniform1f(loc("uSmile"), marks.smile * w);
  g.uniform1f(loc("uChin"), marks.chin * w);
  g.uniform1f(loc("uNose"), marks.nose * w);
  const [e1, e2] = marks.eyes;
  const lid = marks.glasses ? 0 : 1.15; // no blinking behind glasses
  g.uniform4f(loc("uE1"), e1.x * width, e1.y * height, e1.a * w, e1.b * w * lid);
  g.uniform4f(loc("uE2"), e2.x * width, e2.y * height, e2.a * w, e2.b * w * lid);
  const uOpen = loc("uOpen"), uWide = loc("uWide"), uBlink = loc("uBlink");
  let gone = false;
  return {
    draw(open, wide, blink) {
      if (gone || g.isContextLost()) return;
      g.uniform1f(uOpen, Math.max(0, Math.min(1, open)));
      g.uniform1f(uWide, wide);
      g.uniform1f(uBlink, Math.max(0, Math.min(1, blink)));
      g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    },
    dispose() {
      gone = true;
      g.deleteTexture(texture); g.deleteBuffer(buffer); g.deleteProgram(program); g.deleteShader(vs); g.deleteShader(fs);
    },
  };
}
