/* 3D view of a machining part model (three.js, served from vendor/three; nothing is loaded from the internet). */
import * as THREE from '../vendor/three/three.module.js';
import { OrbitControls } from '../vendor/three/OrbitControls.js';

let current = null;

export function show(container, meshes, opts = {}) {
  const keep = opts.keepCamera && current && current.container === container ? current.cameraState() : null;
  if (current) current.dispose();
  container.innerHTML = '';
  const width = container.clientWidth || 800, height = container.clientHeight || 460;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  container.appendChild(renderer.domElement);
  const dark = document.documentElement.dataset.theme === 'dark' || matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.dataset.theme !== 'light';
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(dark ? 0x1b2328 : 0xf2f4f5);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x44505a, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(1, 1.6, 2.2); scene.add(sun);
  const back = new THREE.DirectionalLight(0xffffff, 0.5); back.position.set(-2, -1, -1); scene.add(back);
  const group = new THREE.Group();
  const objects = meshes.map((m) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(m.indices, 1));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ color: m.highlight ? 0xe07a2e : 0x8fa3ad, metalness: 0.35, roughness: 0.55,
      transparent: !m.highlight && meshes.some((x) => x.highlight), opacity: !m.highlight && meshes.some((x) => x.highlight) ? 0.35 : 1 });
    const mesh = new THREE.Mesh(geometry, material);
    group.add(mesh);
    return mesh;
  });
  scene.add(group);
  const box = new THREE.Box3().setFromObject(group), size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 1);
  const camera = new THREE.PerspectiveCamera(35, width / height, radius / 100, radius * 100);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  function view(name) {
    const d = radius / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.78;
    const dir = { top: [0, 0, 1], front: [0, -1, 0.0001], iso: [1, -1.2, 0.9], fit: null }[name];
    const v = dir ? new THREE.Vector3(...dir).normalize() : camera.position.clone().sub(controls.target).normalize();
    camera.up.set(0, 0, 1);
    camera.position.copy(centre).add(v.multiplyScalar(d));
    controls.target.copy(centre);
    camera.updateProjectionMatrix(); controls.update();
  }
  if (keep) { camera.position.copy(keep.position); camera.up.set(0, 0, 1); controls.target.copy(keep.target); controls.update(); } else view('iso');
  let frame = 0, alive = true;
  (function loop() { if (!alive) return; frame = requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); })();
  const resize = new ResizeObserver(() => {
    const w = container.clientWidth, h = container.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
  });
  resize.observe(container);
  current = {
    container,
    view,
    cameraState: () => ({ position: camera.position.clone(), target: controls.target.clone() }),
    dispose() {
      alive = false; cancelAnimationFrame(frame); resize.disconnect(); controls.dispose();
      objects.forEach((o) => { o.geometry.dispose(); o.material.dispose(); });
      renderer.dispose(); renderer.domElement.remove();
      if (current === this) current = null;
    },
  };
  return current;
}
