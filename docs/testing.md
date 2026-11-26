# Validación desde un clon

Desde `desktop/ui`, instala las dependencias fijadas en el lockfile y ejecuta:

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

Las pruebas cubren la edición del lienzo, la colocación y el enrutado de servicios, el historial, la memoria entre sesiones de cámara y el consentimiento del micrófono con adaptadores de prueba. Vite crea `desktop/ui/dist` para Tauri. Para probar Whiteboard en el navegador, usa `npm run dev` y la [URL de Whiteboard](http://127.0.0.1:5183/#whiteboard).

## Prueba con cámara y Zoom

1. Sigue el [tutorial](tutorial.md) con la cámara y el micrófono apropiados. Confirma que el diagrama de ejemplo aparece en la vista de OBS y luego en la vista previa de Zoom.
2. Con la cámara activa, activa **AI Assistant** y dicta una orden. Apaga el asistente y oculta y muestra el diagrama. El estado de escucha debe permanecer apagado y el subtítulo debe desaparecer.
3. Detén y vuelve a iniciar la cámara. Muestra el diagrama y reactiva el asistente manualmente. Conecta uno de los servicios existentes y comprueba que se conserva el trabajo anterior y que no se añade otra instancia del mismo servicio al repetir solo su nombre.

Las pruebas automáticas usan entradas simuladas. Esta prueba manual requiere dispositivos, acceso a Soniox y OpenAI y una instalación funcional de OBS y Zoom.

## Componentes de escritorio y audio

En Windows x64, Tauri requiere el toolchain Rust MSVC, las herramientas de compilación de C++ de Visual Studio y WebView2. Desde `desktop/ui`, tras `npm ci`:

```powershell
npm run tauri -- dev
npm run tauri -- build --no-bundle
```

El modo Tauri comparte las pantallas de Whiteboard. Las funciones de audio pueden mostrar un error de dispositivos sin `zoom-host-bridge.exe`. El [inicio rápido web](../README.md#inicio-rápido) permite usar la cámara y Voice Bridge Whiteboard sin ese ejecutable.

Desde la raíz, ejecuta `cargo test --locked` para el motor de audio. Si tienes el host de audio desde su fuente autorizada, `./scripts/build-package.ps1 -AudioHostProject <directorio-con-Cargo.toml>` genera el ZIP completo. El host vive en un proyecto aparte y el clon público no puede generar ese ZIP por sí solo. El audio bidireccional usa cables virtuales configurados para ambas direcciones. Usa la pizarra y la cámara virtual como recorrido independiente cuando solo necesites presentar el diagrama.
