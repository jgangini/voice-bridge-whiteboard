# Presentar un diagrama en vivo con Voice Bridge Whiteboard

Crea un flujo de Object Storage a Events y Functions y muéstralo en Zoom sobre tu cámara. Empieza con el [inicio rápido](../README.md#inicio-rápido). Para la cámara virtual, instala [OBS Studio para Windows](https://obsproject.com/kb/windows-installation) y abre Zoom Workplace.

## Preparar la pizarra

1. Desde Inicio, abre **Voice Bridge Whiteboard**. Si ejecutaste Vite, abre [Whiteboard en el navegador](http://127.0.0.1:5183/#whiteboard). Pulsa **Start camera** y permite que el navegador use la cámara. Si otra aplicación ya la está usando, deja de usar la cámara física en esa aplicación y vuelve a iniciar la captura en Whiteboard.
2. Pulsa **Show diagram** para mostrar el dibujo sobre el vídeo. Usa **Draw** y arrastra en el lienzo para confirmar que el dibujo se ve. **Undo** revierte el último cambio.
3. Para probar voz, abre **Settings** y guarda una clave de proyecto de Soniox con permiso de transcripción en tiempo real y emisión de claves temporales. Guarda también una clave del proyecto de OpenAI y selecciona un modelo disponible para ese proyecto.
4. Usa un navegador que permita grabar en WebM/Opus, como Chrome. Vuelve a Whiteboard, inicia la cámara si se detuvo y activa **AI Assistant**. Concede acceso al micrófono y comprueba que el pie muestre **Listening**. La pizarra usa el micrófono predeterminado del navegador o de Windows. Ajusta **Dictation language** en Settings para el idioma que vas a hablar.

## Dibujar el flujo

Di «Agrega OCI Object Storage y OCI Events» y luego «Agrega OCI Functions. OCI Object Storage envía a OCI Events y OCI Events a OCI Functions». Observa los tres nombres y comprueba la dirección de las flechas. Para colocar un elemento en un punto concreto, mantén el índice estable donde quieres añadirlo mientras dices el nombre. Con el ratón, puedes elegir **Icon** y hacer clic para marcar el lugar antes de dictar el nombre. Para dibujar sin claves, usa las herramientas de figuras, líneas y texto.

Puedes abrir **Activity history** desde el icono de pulso para revisar la frase y los cambios aplicados. **Stop camera** detiene la captura y el dictado. El diagrama permanece en la pestaña. Al iniciar otra vez, abre el diagrama con **Show diagram** y activa **AI Assistant** cuando quieras volver a dictar. El botón del ojo controla el dibujo. El interruptor **AI Assistant** controla el micrófono para el dictado.

## Presentar en Zoom con OBS

1. Deja abierta la ventana de Whiteboard. Si usas el navegador, pon la pizarra en una ventana dedicada.
2. En OBS, crea una escena. En **Sources**, elige **+ → Window Capture** y selecciona la ventana de Whiteboard o del navegador. En la vista previa, encaja la fuente al lienzo y recorta bordes o barras si hace falta. Añade únicamente la captura de ventana y deja que Whiteboard use la cámara física.
3. Desde **Controls**, pulsa **Start Virtual Camera**. En el selector de vídeo de Zoom elige **OBS Virtual Camera**. En el selector de audio de Zoom conserva tu micrófono habitual para la reunión.
4. En Zoom, desactiva el desenfoque y los fondos virtuales si recortan líneas o etiquetas. Traza una línea o muestra un icono y verifica que aparezca en la vista previa de Zoom.
5. Cuando acabes, desactiva **AI Assistant**, detén la cámara en Whiteboard y pulsa **Stop Virtual Camera** en OBS.

Si Zoom no muestra la cámara virtual, comprueba su estado en OBS y abre de nuevo el selector de vídeo de Zoom. Si el problema continúa, consulta el [diagnóstico oficial de OBS](https://obsproject.com/kb/virtual-camera-troubleshooting). Como alternativa, comparte la ventana de Whiteboard con **Share** en Zoom. [Guía de cámara virtual de OBS](https://obsproject.com/kb/virtual-camera-guide) · [Guía de OBS](https://obsproject.com/kb/quick-start-guide)

## Cómo se aplica una orden

Soniox devuelve el texto provisional para el subtítulo y el texto final para las órdenes. La pizarra busca los nombres en su catálogo y puede resolver localmente una instrucción conocida. Las solicitudes que requieren planificación pueden pasar al modelo de OpenAI junto con el contexto del lienzo. Whiteboard valida la respuesta y aplica los cambios al diagrama. [Arquitectura y almacenamiento](architecture.md)
