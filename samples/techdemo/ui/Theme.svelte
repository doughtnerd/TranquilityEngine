<!--
  Golden Hour Harbour's game UI theme (plan §1.11): warm brass and dusk-blue glass, shared by every screen. Each
  component imports this module; a component's CSS joins every view's cascade when its module is imported (ADR 0423),
  and these rules are global. The theme's custom properties sit on the screens' roots (.screen, .glass, .theme), and
  every element inside inherits them. (A component, not a plain .css file: see the build log, M7a.)
-->
<style>
  :global {
    .screen,
    .glass,
    .theme {
      --ink: #fdf3e1;
      --ink-muted: #e9d6b4cc;
      --brass: #d9a54a;
      --brass-dark: #8a5c1e;
      --brass-light: #ffe2a0;
      --dusk: #1b2233d9;
      --dusk-deep: #10141fee;
      --glass: #22304acc;
      --focus: #ffd57a;
      --danger: #e2735a;
    }

    .screen {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      color: var(--ink);
    }

    /* Frosted glass: blurs the UI below it (the screens under a pause menu); the scene behind is dimmed by the tint. */
    .glass {
      background-color: var(--glass);
      backdrop-filter: blur(10px) saturate(1.3);
      border: 1px solid #ffe2a055;
      border-radius: 14px;
      box-shadow: 0 10px 30px #0008;
      padding: 24px;
      flex-direction: column;
      gap: 12px;
    }

    .heading {
      font-size: 30px;
      font-weight: bold;
      color: var(--brass-light);
      text-shadow: 0 2px 6px #000a;
    }

    .muted {
      color: var(--ink-muted);
      font-size: 16px;
    }

    button {
      min-width: 260px;
      height: 52px;
      padding: 0 20px;
      border-radius: 10px;
      background-color: #2d3a55e6;
      border: 1px solid #ffe2a044;
      hover-color: #3c4d70;
      pressed-color: #1c2538;
      focus-color: #4a5c84;
      justify-content: center;
      align-items: center;
      color: var(--ink);
      font-size: 20px;
      transition: scale 120ms ease-out;
    }

    button:hover {
      scale: 1.03;
    }

    button.primary {
      background-image: linear-gradient(180deg, #e8b75a, #b07a2a);
      border: 1px solid #ffe7b0;
      hover-color: #f0c46c;
      pressed-color: #a06c22;
      focus-color: #ffd57a;
      color: #2a1a06;
      font-weight: bold;
    }

    input[type="range"] {
      width: 260px;
      accent-color: var(--brass);
    }

    input[type="range"]::-webkit-slider-thumb {
      width: 14px;
      height: 22px;
      border-radius: 4px;
      background-color: var(--brass-light);
      box-shadow: 0 1px 3px #0008;
    }

    input[type="checkbox"],
    input[type="radio"] {
      accent-color: var(--brass);
    }

    select {
      width: 260px;
      height: 40px;
      background-color: #1d273b;
      border: 1px solid #ffe2a055;
      border-radius: 8px;
      color: var(--ink);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    :global {
      button {
        transition: none;
      }
      button:hover {
        scale: 1;
      }
    }
  }
</style>
