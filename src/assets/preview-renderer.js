import { drawFrame, frameGeometry, frameSize } from "./camera.js";

const vertex = `
  attribute vec2 position;
  uniform vec2 mirror;
  uniform vec2 rotation;
  varying vec2 uv;
  void main() {
    vec2 p = vec2(position.x, -position.y) * mirror;
    uv = 0.5 + 0.5 * vec2(dot(p, rotation), dot(p, vec2(-rotation.y, rotation.x)));
    gl_Position = vec4(position, 0.0, 1.0);
  }`;

const fragment = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  uniform sampler2D frame;
  uniform vec2 pixel;
  uniform vec3 effects;
  varying vec2 uv;
  vec3 corrected(vec2 point) {
    vec3 rgb = clamp(texture2D(frame, point).rgb * effects.x, 0.0, 1.0);
    return clamp((rgb - 0.5) * effects.y + 0.5, 0.0, 1.0);
  }
  void main() {
    vec3 rgb = corrected(uv);
    if (effects.z > 0.0 && all(greaterThanEqual(uv, pixel)) && all(lessThanEqual(uv, 1.0 - pixel))) {
      vec2 dx = vec2(pixel.x, 0.0);
      vec2 dy = vec2(0.0, pixel.y);
      vec3 mean = (corrected(uv - dx) + corrected(uv + dx) + corrected(uv - dy) + corrected(uv + dy)) * 0.25;
      rgb += effects.z * (rgb - mean);
    }
    gl_FragColor = vec4(rgb, 1.0);
  }`;

/** Draw the same profile effects as a photograph, without reading preview pixels back to the CPU. */
export function createPreviewRenderer(canvas) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
  if (!gl) return { draw: (frame, profile, edge) => drawFrame(canvas, frame, profile, edge), clear() {} };

  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Could not start the accelerated camera preview.");
  gl.useProgram(program);

  const points = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, "position");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const uniforms = Object.fromEntries(["mirror", "rotation", "pixel", "effects"].map(name => [name, gl.getUniformLocation(program, name)]));
  let textureWidth = 0, textureHeight = 0;

  return {
    draw(frame, profile, edge) {
      if (gl.isContextLost()) throw new Error("The graphics context for the camera preview was lost.");
      const { width, height, outputWidth, outputHeight } = frameGeometry(frame, profile.rotation, edge);
      if (canvas.width !== outputWidth) canvas.width = outputWidth;
      if (canvas.height !== outputHeight) canvas.height = outputHeight;
      gl.viewport(0, 0, outputWidth, outputHeight);
      const [sourceWidth, sourceHeight] = frameSize(frame);
      if (sourceWidth === textureWidth && sourceHeight === textureHeight) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
        textureWidth = sourceWidth;
        textureHeight = sourceHeight;
      }
      const angle = profile.rotation * Math.PI / 180;
      gl.uniform2f(uniforms.mirror, profile.mirrorX ? -1 : 1, profile.mirrorY ? -1 : 1);
      gl.uniform2f(uniforms.rotation, Math.cos(angle), Math.sin(angle));
      gl.uniform2f(uniforms.pixel, 1 / width, 1 / height);
      gl.uniform3f(uniforms.effects, (profile.brightness ?? 100) / 100, (profile.contrast ?? 100) / 100, (profile.imageSharpness ?? 0) / 100);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    clear() {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      textureWidth = textureHeight = 0;
    },
  };
}
