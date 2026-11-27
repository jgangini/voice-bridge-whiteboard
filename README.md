<p align="center">
  <img src="docs/assets/portada.png" width="224" alt="Una mano convierte una onda de voz en un diagrama sobre una pizarra">
</p>

<h3 align="center">Voice Bridge Whiteboard</h3>

<p align="center">Dibuja sobre tu cámara y explica arquitecturas en vivo con el ratón, gestos y voz. Comparte la composición como ventana en Zoom o como cámara virtual con OBS.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Licencia-MIT-165D63?style=flat-square" alt="Licencia MIT del código propio"></a>
  <a href="docs/tutorial.md"><img src="https://img.shields.io/badge/Plataforma-Windows-245D83?style=flat-square" alt="Windows"></a>
</p>

<p align="center"><strong>Tecnologías</strong></p>

<p align="center">
  <a href="desktop/ui/package.json"><img src="https://img.shields.io/badge/React%20%2B%20TypeScript-Web-245D83?style=flat-square" alt="React y TypeScript"></a>
  <a href="desktop/ui/src-tauri/Cargo.toml"><img src="https://img.shields.io/badge/Rust%20%2B%20Tauri-Escritorio-245D83?style=flat-square" alt="Rust y Tauri"></a>
  <a href="docs/architecture.md"><img src="https://img.shields.io/badge/MediaPipe-Gestos%20locales-245D83?style=flat-square" alt="MediaPipe para gestos"></a>
  <a href="docs/tutorial.md"><img src="https://img.shields.io/badge/OBS%20%2B%20Zoom-Video-245D83?style=flat-square" alt="OBS y Zoom para vídeo"></a>
</p>

<p align="center">
  <a href="#inicio-rápido">Inicio rápido</a> ·
  <a href="docs/tutorial.md">Tutorial de OBS y Zoom</a> ·
  <a href="docs/architecture.md">Arquitectura</a> ·
  <a href="docs/testing.md">Pruebas</a>
</p>

## Inicio rápido

Necesitas Windows, Git, Node.js compatible con [la versión del proyecto](desktop/ui/package.json) y un navegador moderno. La ruta más corta requiere Node.js 22.12 o superior dentro de la rama 22, o Node.js 24.

```powershell
git clone https://github.com/jgangini/voice-bridge-whiteboard.git
cd voice-bridge-whiteboard/desktop/ui
npm ci
npm run dev
```

1. Abre [Whiteboard](http://127.0.0.1:5183/#whiteboard). Selecciona **Draw** o una figura y dibuja con el ratón. Puedes probar este recorrido sin claves, cámara ni micrófono.
2. Para dibujar encima de la cámara, pulsa **Start camera**, concede permiso y pulsa **Show diagram**. Whiteboard usa la cámara que le asigna el navegador.
3. Para dictar comandos, abre **Settings**, agrega las claves de **Soniox** y **OpenAI** que falten y activa **AI Assistant** en Whiteboard. Consulta el [tutorial de voz, OBS y Zoom](docs/tutorial.md).
4. Para presentar, comparte la ventana por Zoom o envíala a **OBS Virtual Camera**. La [guía de captura](docs/tutorial.md#presentar-en-zoom-con-obs) explica el encuadre y qué micrófono elegir.

## Instalación en Windows

Descarga el instalador x64 de la [página de versiones](https://github.com/jgangini/voice-bridge-whiteboard/releases) y abre **Voice Bridge Whiteboard** desde Inicio. Puedes dibujar con el ratón en cuanto abras la aplicación. Instala OBS solo si quieres presentar la composición como cámara virtual.

Para compilar el instalador usa Windows x64, Rust MSVC, las herramientas C++ de Visual Studio, Node.js y WebView2. Desde la raíz y después de instalar las dependencias de la interfaz con `npm ci` en `desktop/ui`, ejecuta `./scripts/build-package.ps1`. El instalador de usuario se genera en `target/distribution/`.

Si usabas la aplicación combinada con la misma cuenta de Windows, Whiteboard recupera las claves de proyecto de Soniox y OpenAI al abrir la configuración y guarda su propia copia protegida. **Settings** muestra cada clave enmascarada. Allí puedes elegir **Dictation language**, reemplazar una clave o agregar la que falte. El consumo de las API se factura en tus cuentas de los proveedores. [Migración de claves](docs/tutorial.md#migrar-desde-la-aplicación-combinada) · [Voice Bridge para traducir la reunión](https://github.com/jgangini/voice-bridge)
## Documentación

- [Arquitectura](docs/architecture.md) para seguir las rutas de cámara, voz y vídeo.
- [Tutorial](docs/tutorial.md) para construir un flujo y mostrarlo en una reunión.
- [Pruebas](docs/testing.md) para validar un cambio, comprobar la integración y compilar los componentes disponibles.
- [Recursos de terceros](docs/third-party.md) para licencias, avisos y arte opcional.
