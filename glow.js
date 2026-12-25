// The living light behind the cover: one full-screen shader.
const VERTEX = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
const FRAGMENT = `precision highp float;
uniform vec2 size, center; uniform float time, radius, energy; uniform vec3 c1, c2, c3;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);
 return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float flow(vec2 p){float v=0.,a=.5;for(int i=0;i<3;i++){v+=a*noise(p);p=mat2(1.6,1.2,-1.2,1.6)*p;a*=.5;}return v;}
void main(){
 vec2 p=(gl_FragCoord.xy-center)/radius; float r=length(p), a=atan(p.y,p.x), t=time;
 float wave=.5*sin(a*2.+t*.5)+.32*sin(a*3.-t*.62+1.7)+.16*sin(a*4.+t*.8+4.); // whole turns only: no seam
 vec2 q=p*.6+vec2(sin(t*.21),cos(t*.17))*.7;
 float w=flow(q), v=flow(q*.9+w*1.2+vec2(cos(t*.19),sin(t*.23))*.6);
 float edge=.97+wave*(.07+.08*energy)+(v-.45)*.42+.025*sin(t*.4);
 float ring=exp(-pow((r-edge)/(.25+.2*w),2.));
 float halo=exp(-max(r-edge,0.)*2.)*.42, core=smoothstep(edge+.2,edge-.95,r)*.3;
 float turn=.5+.5*sin(p.x*1.2-p.y*.9+t*.33+v*2.6), other=.5+.5*sin(p.y*1.3+p.x*.6-t*.27+w*2.8);
 vec3 tint=mix(mix(c1,c2,smoothstep(.05,.95,turn)),c3,smoothstep(.45,1.,other)*.9);
 vec3 light=tint*(ring*.9+halo+core)+vec3(1.)*pow(ring,5.)*.1;
 vec3 color=vec3(.035,.035,.05)+light;
 color=color/(1.+color*.28)+(hash(gl_FragCoord.xy)-.5)/200.; // still grain: hides colour steps without shimmer
 gl_FragColor=vec4(color,1.);
}`;

export function createGlow(canvas) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false });
  if (!gl) return { colors() {}, set() {}, place() {} }; // the page stays usable on its plain background
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  const at = Object.fromEntries(["size", "center", "time", "radius", "energy", "c1", "c2", "c3"]
    .map((name) => [name, gl.getUniformLocation(program, name)]));

  const SCALE = 0.55; // soft light needs few pixels, and the phone stays cool
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const now = { colors: [[0.45, 0.3, 1], [1, 0.35, 0.6], [1, 0.65, 0.3]], energy: 0.4, x: 0, y: 0, radius: 200 };
  const goal = structuredClone(now);
  let time = 40, last = 0, frame = 0;

  function draw(stamp) {
    frame = 0;
    const step = Math.min(0.05, (stamp - last) / 1000 || 0);
    last = stamp;
    const drift = (seconds) => (still.matches ? 1 : 1 - Math.exp(-step / seconds));
    const colour = drift(1.6), mood = drift(2.5), move = drift(0.35);
    now.colors.forEach((color, i) => color.forEach((_, n) => { color[n] += (goal.colors[i][n] - color[n]) * colour; }));
    for (const name of ["energy", "x", "y", "radius"]) now[name] += (goal[name] - now[name]) * (name === "energy" ? mood : move);
    if (!still.matches) time += step * (0.45 + now.energy * 0.55);
    const width = Math.round(innerWidth * SCALE), height = Math.round(innerHeight * SCALE);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    gl.uniform2f(at.size, width, height);
    gl.uniform2f(at.center, now.x * SCALE, height - now.y * SCALE);
    gl.uniform1f(at.radius, now.radius * SCALE);
    gl.uniform1f(at.time, time);
    gl.uniform1f(at.energy, now.energy);
    now.colors.forEach((color, i) => gl.uniform3fv(at[`c${i + 1}`], color));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!still.matches) wake();
  }
  const wake = () => { if (!frame && !document.hidden) frame = requestAnimationFrame(draw); };
  document.addEventListener("visibilitychange", wake);
  addEventListener("resize", wake);
  return {
    colors(three) { goal.colors = structuredClone(three); wake(); },
    set(energy) { goal.energy = energy; wake(); },
    place(x, y, radius, atOnce) { Object.assign(goal, { x, y, radius }); if (atOnce) Object.assign(now, { x, y, radius }); wake(); },
  };
}
