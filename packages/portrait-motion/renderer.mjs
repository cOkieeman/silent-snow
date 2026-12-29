import { blendFrames, ease, interpolate, mix } from './timeline.mjs';

const vertex = `
  attribute vec4 point;
  uniform mat3 matrix;
  varying vec2 uv;
  void main() {
    vec2 pos = (matrix * vec3(point.xy, 1.)).xy;
    gl_Position = vec4((pos / vec2(967., 2160.) * 2. - 1.) * vec2(1., -1.), 0., 1.);
    uv = point.zw;
  }`;
const fragment = `
  precision highp float;
  uniform sampler2D image, last;
  uniform vec4 rect, lastRect;
  uniform vec2 feather;
  uniform float weight;
  varying vec2 uv;
  void main() {
    vec4 color = texture2D(image, rect.xy + uv * rect.zw);
    if (weight < 1.) color = mix(texture2D(last, lastRect.xy + uv * lastRect.zw), color, weight);
    if (feather.x > 0.) {
      vec2 edge = smoothstep(vec2(0.), feather, min(uv, 1. - uv));
      color *= edge.x * edge.y;
    }
    gl_FragColor = color;
  }`;

function transform(x, y, scale = 1, degrees = 0) {
  const a = Math.cos(degrees * Math.PI / 180) * scale;
  const b = Math.sin(degrees * Math.PI / 180) * scale;
  return [a, b, -b, a, x, y];
}
function multiply([a,b,c,d,x,y], [e,f,g,h,u,v]) {
  return [a*e+c*f, b*e+d*f, a*g+c*h, b*g+d*h, a*u+c*v+x, b*u+d*v+y];
}
const chain = (...layers) => layers.reduce(multiply);

function bodyMesh(buffer) {
  const [nx, ny, count, frames] = new Uint16Array(buffer, 0, 4);
  const points = new Uint16Array(buffer, 8, count);
  const delta = new Int8Array(buffer, 8 + count * 2);
  if (nx !== 45 || ny !== 73 || frames !== 120 || delta.length !== count * frames * 2 ||
      points.some(i => i >= nx * ny)) throw Error('Invalid portrait rig');
  const coords = new Float32Array(nx * ny * 4);
  const indices = new Uint16Array(6 * (nx - 1) * (ny - 1));
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const p = y * nx + x;
      coords.set([x * 22, y * 30, x / (nx - 1), y / (ny - 1)], p * 4);
      if (y < ny - 1 && x < nx - 1) {
        indices.set([p, p+nx, p+1, p+1, p+nx, p+nx+1], 6 * (y * (nx - 1) + x));
      }
    }
  }
  function deform(phase) {
    const frame = Math.floor(phase / 2);
    const fraction = phase / 2 - frame;
    for (let j = 0; j < count; j++) {
      const k = points[j] * 4;
      const a = (frame * count + j) * 2;
      const b = ((frame + 1) % frames * count + j) * 2;
      coords[k] = coords[k+2] * 968 + mix(delta[a], delta[b], fraction) / 8;
      coords[k+1] = coords[k+3] * 2160 + mix(delta[a+1], delta[b+1], fraction) / 8;
    }
    return coords;
  }
  return { indices, deform };
}

function tile(layer, i, width, height) {
  const [top, columns, frames] = layer.clip.zones[i];
  const id = frames[layer.pose.zones[i]];
  const x = id % columns * (width + 4) + 2;
  const y = top + Math.floor(id / columns) * (height + 4) + 2;
  const { w, h } = layer.texture;
  return [x / w, y / h, width / w, height / h];
}

export function renderer(canvas, data, rig) {
  const mesh = bodyMesh(rig);
  const gl = canvas.getContext('webgl', {
    alpha: true, premultipliedAlpha: true, antialias: false, depth: false, powerPreference: 'low-power'
  });
  if (!gl || gl.getParameter(gl.MAX_TEXTURE_SIZE) < 2048) throw Error('No compatible WebGL context');
  const program = gl.createProgram();
  const buffers = [];
  const textures = new Set();
  const uniforms = {};
  const contextLoss = gl.getExtension('WEBGL_lose_context');
  let point, frame, quad, disposed = false;

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (!gl.isContextLost()) {
      for (const item of textures) gl.deleteTexture(item);
      for (const item of buffers) gl.deleteBuffer(item);
      gl.useProgram(null);
      gl.deleteProgram(program);
      contextLoss?.loseContext();
    }
    textures.clear();
    buffers.length = 0;
  }
  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  function buffer(target, values) {
    const item = gl.createBuffer();
    buffers.push(item);
    gl.bindBuffer(target, item);
    if (values) gl.bufferData(target, values, gl.STATIC_DRAW);
    return item;
  }
  function check() {
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error('Portrait drawing failed');
  }

  try {
    compile(gl.VERTEX_SHADER, vertex);
    compile(gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    for (const name of ['matrix','weight','image','last','rect','lastRect','feather']) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    gl.uniform1i(uniforms.image, 0);
    gl.uniform1i(uniforms.last, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    buffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
    frame = buffer(gl.ARRAY_BUFFER);
    quad = buffer(gl.ARRAY_BUFFER, new Float32Array([0,0,0,0, 1,0,1,0, 0,1,0,1, 1,1,1,1]));
    point = gl.getAttribLocation(program, 'point');
    gl.enableVertexAttribArray(point);
    check();
  } catch (error) {
    dispose();
    throw error;
  }

  function upload(image) {
    const handle = gl.createTexture();
    if (!handle) throw Error('Cannot allocate portrait texture');
    textures.add(handle);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    check();
    return { handle, w: image.naturalWidth, h: image.naturalHeight };
  }
  function release(texture) {
    if (textures.delete(texture.handle)) gl.deleteTexture(texture.handle);
  }
  const full = [0,0,1,1];
  function draw(texture, matrix, w = texture.w, h = texture.h, rect = full,
                old = texture, lastRect = rect, weight = 1) {
    const isMesh = w === 0;
    const [a,b,c,d,x,y] = isMesh ? matrix : multiply(matrix, [w,0,0,h,0,0]);
    gl.uniformMatrix3fv(uniforms.matrix, false, [a,b,0,c,d,0,x,y,1]);
    gl.uniform4fv(uniforms.rect, rect);
    gl.uniform4fv(uniforms.lastRect, lastRect);
    gl.uniform1f(uniforms.weight, weight);
    gl.uniform2f(uniforms.feather, rect === full ? 0 : 10/w, rect === full ? 0 : 10/h);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, old.handle);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture.handle);
    gl.bindBuffer(gl.ARRAY_BUFFER, isMesh ? frame : quad);
    gl.vertexAttribPointer(point, 4, gl.FLOAT, false, 0, 0);
    if (isMesh) gl.drawElements(gl.TRIANGLES, mesh.indices.length, gl.UNSIGNED_SHORT, 0);
    else gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function paint(parts, phase, current, previous, age) {
    const [px,py,rot,breath,swing] = interpolate(data.drift, phase);
    const action = interpolate(current.clip.action, current.pose.frame);
    if (previous) {
      const before = interpolate(previous.clip.action, previous.pose.frame);
      const t = ease(age / blendFrames);
      action.forEach((v, i) => { action[i] = mix(before[i], v, t); });
    }
    const [resp,x,y,turn,pendant] = action;
    const head = chain(transform(288+px/2, py/2, 0.25, rot),
      transform(28+x, -12+y+breath, 1, turn), transform(-888, -1348));
    const face = multiply(head, transform(384,656));
    const jewel = chain(head, transform(348,748,1,swing+pendant), transform(-48,-20));

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, frame);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.deform(phase), gl.DYNAMIC_DRAW);
    draw(parts.body, [1,0,0,1+resp*0.01,0,-21.6*resp], 0);
    draw(parts.head, multiply(head, transform(224,152)));
    data.bounds.forEach(([u,v,w,h], i) => {
      const rect = tile(current, i, w, h);
      const t = !previous ? 1 : i === 3 ? ease((age - 2) / 7) : ease(age / 6);
      draw(current.texture, multiply(face, transform(u*2, v*2)), w*2, h*2, rect,
        previous?.texture, previous ? tile(previous, i, w, h) : rect, t);
    });
    draw(parts.tassel, jewel);
  }

  return { upload, release, paint, check, dispose };
}
