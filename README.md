# BioReact Lite

`BioReact-Lite` fue reorganizado para ejecutarse directamente en el navegador usando `Pyodide`, tomando como base la arquitectura de `MicrobialKineticsLab`.

## Que hace

- Simula cultivo `batch`, `fed-batch` y `continuo`.
- Permite cambiar el modelo de crecimiento e inhibicion.
- Calcula biomasa, sustrato, producto, volumen, tasas y dilucion en el navegador.
- Añade esquemas opcionales de control `P`, `I`, `D`, `PI`, `PD` y `PID` para quimiostato con:
  - error `e(t)=S(t)-S_set`
  - variable manipulada `D(t)`
  - `Kc` editable como valor numerico libre
  - alcance actual: solo cineticas `Monod` y `Haldane`

Cuando el control esta apagado, el comportamiento busca conservar la experiencia base de `MicrobialKineticsLab`.

## Estructura

- `index.html`: interfaz principal
- `styles.css`: estilos
- `app.js`: logica del frontend y graficas con `Plotly`
- `simulator.py`: motor numerico ejecutado con `Pyodide`
- `app.py`: implementacion legacy en `Streamlit`, conservada solo como referencia

## GitHub Pages

Con GitHub Pages configurado como `Deploy from a branch` sobre `main`, la app queda servida directamente desde:

`https://ebalderasr.github.io/BioReact-Lite/`

La app es estatica, usa rutas relativas (`./styles.css`, `./app.js`, `./simulator.py`) y no requiere backend, asi que puede publicarse igual que `MicrobialKineticsLab`.

## Ejecutar localmente

El navegador no cargara `Pyodide` correctamente desde `file://`, asi que sirve el directorio con un servidor local:

```bash
cd /home/ebald/github/BioReact-Lite
python3 -m http.server 8000
```

Luego abre:

`http://localhost:8000`

## Nota de migracion

La entrada principal del proyecto ya no es `Streamlit`; ahora es `index.html`.
