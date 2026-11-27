# Validación desde un clon

Desde `desktop/ui`, instala las dependencias fijadas en el lockfile y ejecuta:

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

Las pruebas cubren la edición del lienzo, la colocación y el enrutado de servicios, el historial, la memoria entre sesiones de cámara y el consentimiento del micrófono con adaptadores de prueba. Vite crea `desktop/ui/dist` para Tauri. Para probar Whiteboard en el navegador, usa `npm run dev` y la [URL de Whiteboard](http://127.0.0.1:5183/#whiteboard).

Para probar con datos desechables, abre la [demo vacía](http://127.0.0.1:5183/?scenario=empty#whiteboard). Cambia el idioma o el modelo, dibuja una figura y pulsa **Undo** para generar actividad. Al recargar, la demo empieza de nuevo. Puedes abrir la URL habitual en otra pestaña para comprobar que conserva su historial y sus preferencias.

## Prueba con cámara y Zoom

1. Sigue el [tutorial](tutorial.md) con la cámara y el micrófono apropiados. Confirma que el diagrama de ejemplo aparece en la vista de OBS y luego en la vista previa de Zoom.
2. Con la cámara activa, activa **AI Assistant** y dicta una orden. Apaga el asistente y oculta y muestra el diagrama. El estado de escucha debe permanecer apagado y el subtítulo debe desaparecer.
3. Detén y vuelve a iniciar la cámara. Muestra el diagrama y reactiva el asistente manualmente. Conecta uno de los servicios existentes y comprueba que se conserva el trabajo anterior y que no se añade otra instancia del mismo servicio al repetir solo su nombre.

Las pruebas automáticas usan entradas simuladas. Esta prueba manual requiere dispositivos, acceso a Soniox y OpenAI y una instalación funcional de OBS y Zoom.

## Escritorio e instalador

En Windows x64, instala Rust MSVC, las herramientas C++ de Visual Studio, WebView2 y las dependencias de la interfaz. Desde la raíz:

```powershell
cargo test --locked --manifest-path desktop/ui/src-tauri/Cargo.toml
./scripts/build-package.ps1
```

Abre el instalador NSIS generado en `target/distribution/`. Desde Inicio, abre **Voice Bridge Whiteboard**, dibuja una figura y comprueba que la configuración muestre las claves de dictado y del asistente. El host de audio, los cables virtuales y Docker pertenecen al recorrido del traductor.

Compila el instalador desde un clon limpio de Git. El empaquetado comprueba `desktop/ui/public` y se detiene si encuentra archivos locales ajenos al repositorio, incluidos los ignorados por Git. Puedes usar arte opcional en tu copia de desarrollo.
