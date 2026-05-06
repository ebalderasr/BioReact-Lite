const controls = [
  "mu_max",
  "Ks",
  "Ki",
  "Kip",
  "kp",
  "Yxs",
  "kd",
  "alpha",
  "beta",
  "X0",
  "S0",
  "P0",
  "V_working",
  "F",
  "V_max",
  "S_r",
  "D",
  "dt",
  "t_final",
  "control_setpoint",
  "control_kc",
  "control_tau_i",
  "control_tau_d",
  "control_min",
  "control_max",
];

const modelMeta = {
  monod: {
    label: "Monod",
    cardTitle: "Ecuación de crecimiento: Monod",
    equationHtml: "μ(S) = <span class=\"frac\"><span class=\"top\">μ<sub>max</sub>S</span><span class=\"bottom\">K<sub>s</sub> + S</span></span>",
    description: "Modelo de saturación simple. La tasa específica aumenta con el sustrato y se aproxima a μmax cuando el medio deja de ser limitante.",
  },
  monod_cell_death: {
    label: "Monod con muerte celular",
    cardTitle: "Ecuación de crecimiento: Monod con muerte celular",
    equationHtml: "μ(S) = <span class=\"frac\"><span class=\"top\">μ<sub>max</sub>S</span><span class=\"bottom\">K<sub>s</sub> + S</span></span>",
    description: "Mantiene la cinética de Monod, pero el balance de biomasa incorpora un término de muerte o decaimiento celular k<sub>d</sub>.",
  },
  haldane: {
    label: "Haldane / Andrews",
    cardTitle: "Ecuación de crecimiento: Haldane / Andrews",
    equationHtml: "μ(S) = <span class=\"frac\"><span class=\"top\">μ<sub>max</sub>S</span><span class=\"bottom\">K<sub>s</sub> + S + S<sup>2</sup>/K<sub>i</sub></span></span>",
    description: "Representa inhibición por sustrato. A concentraciones altas de sustrato, el término S²/Ki frena el crecimiento.",
  },
  product_competitive: {
    label: "Inhibición competitiva por producto",
    cardTitle: "Ecuación de crecimiento: inhibición competitiva por producto",
    equationHtml: "μ(S,P) = <span class=\"frac\"><span class=\"top\">μ<sub>max</sub>S</span><span class=\"bottom\">S + K<sub>s</sub>(1 + P/K<sub>ip</sub>)</span></span>",
    description: "El producto compite con el sustrato y aumenta la constante aparente de saturación.",
  },
  product_noncompetitive: {
    label: "Inhibición no competitiva por producto",
    cardTitle: "Ecuación de crecimiento: inhibición no competitiva por producto",
    equationHtml: "μ(S,P) = <span class=\"frac\"><span class=\"top\">μ<sub>max</sub>S</span><span class=\"bottom\">K<sub>s</sub> + S</span></span><span class=\"frac\"><span class=\"top\">K<sub>ip</sub></span><span class=\"bottom\">K<sub>ip</sub> + P</span></span>",
    description: "El producto reduce la μmax efectiva independientemente de cuánto sustrato siga habiendo en el medio.",
  },
  product_linear: {
    label: "Inhibición lineal por producto",
    cardTitle: "Ecuación de crecimiento: inhibición lineal por producto",
    equationHtml: "μ(S,P) = μ<sub>Monod</sub>(S)(1 - k<sub>p</sub>P)",
    description: "La presencia de producto reduce la tasa de crecimiento de manera lineal. El crecimiento se anula cuando P = 1/kp.",
  },
  product_exponential: {
    label: "Inhibición exponencial por producto",
    cardTitle: "Ecuación de crecimiento: inhibición exponencial por producto",
    equationHtml: "μ(S,P) = μ<sub>Monod</sub>(S)e<sup>-k<sub>p</sub>P</sup>",
    description: "La velocidad específica decae exponencialmente con la acumulación de producto.",
  },
};

const cultureMeta = {
  batch:      { label: "Lote (Batch)",               systemTitle: "Balances del cultivo en lote" },
  fedbatch:   { label: "Lote alimentado (Fed-batch)", systemTitle: "Balances del lote alimentado" },
  continuous: { label: "Continuo (Chemostat)",        systemTitle: "Balances del cultivo continuo" },
};

let pyodide;
let isReady = false;

function debounce(fn, delay) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

const debouncedRun = debounce(runSimulation, 100);

function fmt(value, digits = 3, unit = "") {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "-";
  }
  return `${Number(value).toFixed(digits)}${unit}`;
}

function collectParams() {
  const params = Object.fromEntries(
    controls.map((id) => [id, Number(document.getElementById(id).value)]),
  );
  params.growth_model  = document.getElementById("growth_model").value;
  params.product_mode  = document.getElementById("product_mode").value;
  params.culture_mode  = document.getElementById("culture_mode").value;
  params.vmax_mode = document.getElementById("vmax_mode").value;
  params.control_mode = document.getElementById("control_mode").value;
  params.control_variable = document.getElementById("control_variable").value;
  params.control_target = document.getElementById("control_target").value;
  params.control_action = "book";
  return params;
}

function syncOutputs() {
  for (const id of controls) {
    const node = document.getElementById(`${id}_value`);
    if (node) {
      node.textContent = fmt(document.getElementById(id).value);
    }
  }
}

function clampNumericInput(id) {
  const input = document.getElementById(id);
  if (!input || input.tagName !== "INPUT" || input.type !== "number") {
    return;
  }

  const value = Number(input.value);
  if (!Number.isFinite(value)) {
    return;
  }

  const minAttr = input.getAttribute("min");
  const maxAttr = input.getAttribute("max");
  let next = value;

  if (minAttr !== null) next = Math.max(next, Number(minAttr));
  if (maxAttr !== null) next = Math.min(next, Number(maxAttr));

  if (next !== value) {
    input.value = String(next);
  }
}

function actuatorMeta(cultureMode, target = document.getElementById("control_target")?.value ?? "D") {
  if (cultureMode === "continuous" && target === "S_r") {
    return {
      variable: "S_r",
      label: "Sustrato de alimentacion S_r",
      unit: " g/L",
      min: 0,
      max: 450,
      step: 1,
      baseLabel: "S<sub>r,0</sub> (g/L)",
    };
  }
  return {
    variable: "D",
    label: "Dilucion D",
    unit: " h⁻¹",
    min: 0,
    max: 1.5,
    step: 0.01,
    baseLabel: "D<sub>0</sub> (h<sup>-1</sup>)",
  };
}

function controlledVariableMeta(variable) {
  if (variable === "X") {
    return { key: "X", label: "Biomasa X", unit: "g/L", setpoint: "Xset", equation: "X(t) - X&#770;" };
  }
  if (variable === "P") {
    return { key: "P", label: "Producto P", unit: "g/L", setpoint: "Pset", equation: "P(t) - P&#770;" };
  }
  return { key: "S", label: "Sustrato S", unit: "g/L", setpoint: "Sset", equation: "S(t) - S&#770;" };
}

function controlModeMeta(controlMode, actuator = actuatorMeta(document.getElementById("culture_mode")?.value ?? "continuous")) {
  const m = actuator.variable;
  const bhat = m === "S_r" ? "S<sub>r</sub>&#770;" : "D&#770;";
  if (controlMode === "integral") {
    return {
      label: "Integral (I)",
      equation: `${m}(t) = ${bhat} + <span class="frac"><span class="top">K<sub>c</sub></span><span class="bottom">&tau;<sub>I</sub></span></span>&int;<sub>0</sub><sup>t</sup>E(&xi;) d&xi;`,
    };
  }
  if (controlMode === "derivative") {
    return {
      label: "Derivativo (D)",
      equation: `${m}(t) = ${bhat} + K<sub>c</sub>&tau;<sub>D</sub><span class="frac"><span class="top">dE</span><span class="bottom">dt</span></span>`,
    };
  }
  if (controlMode === "pi") {
    return {
      label: "PI",
      equation: `${m}(t) = ${bhat} + K<sub>c</sub>E(t) + <span class="frac"><span class="top">K<sub>c</sub></span><span class="bottom">&tau;<sub>I</sub></span></span>&int;<sub>0</sub><sup>t</sup>E(&xi;) d&xi;`,
    };
  }
  if (controlMode === "pd") {
    return {
      label: "PD",
      equation: `${m}(t) = ${bhat} + K<sub>c</sub>E(t) + K<sub>c</sub>&tau;<sub>D</sub><span class="frac"><span class="top">dE</span><span class="bottom">dt</span></span>`,
    };
  }
  if (controlMode === "pid") {
    return {
      label: "PID",
      equation: `${m}(t) = ${bhat} + K<sub>c</sub>E(t) + <span class="frac"><span class="top">K<sub>c</sub></span><span class="bottom">&tau;<sub>I</sub></span></span>&int;<sub>0</sub><sup>t</sup>E(&xi;) d&xi; + K<sub>c</sub>&tau;<sub>D</sub><span class="frac"><span class="top">dE</span><span class="bottom">dt</span></span>`,
    };
  }
  return {
    label: "Proporcional (P)",
    equation: `${m}(t) = ${bhat} + K<sub>c</sub>E(t)`,
  };
}

function controlIsActive(cultureMode = document.getElementById("culture_mode").value) {
  const model = document.getElementById("growth_model").value;
  return cultureMode === "continuous"
    && ["monod", "haldane"].includes(model)
    && document.getElementById("control_mode").value !== "off";
}

function syncControlBounds() {
  const cultureMode = document.getElementById("culture_mode").value;
  const target = document.getElementById("control_target").value;
  const meta = actuatorMeta(cultureMode, target);
  const minInput = document.getElementById("control_min");
  const maxInput = document.getElementById("control_max");
  const minLabel = document.getElementById("control-min-label");
  const maxLabel = document.getElementById("control-max-label");

  minInput.min = meta.min;
  minInput.max = meta.max;
  minInput.step = meta.step;
  maxInput.min = meta.min;
  maxInput.max = meta.max;
  maxInput.step = meta.step;

  if (Number(minInput.value) < Number(minInput.min)) minInput.value = minInput.min;
  if (Number(maxInput.value) > Number(maxInput.max)) maxInput.value = maxInput.max;
  if (Number(maxInput.value) < Number(minInput.value)) maxInput.value = minInput.value;

  if (minLabel) minLabel.textContent = `${meta.label} minima`;
  if (maxLabel) maxLabel.textContent = `${meta.label} maxima`;
}

function updateConditionalControls() {
  const model       = document.getElementById("growth_model").value;
  const productMode = document.getElementById("product_mode").value;
  const cultureMode = document.getElementById("culture_mode").value;
  const vmaxMode = document.getElementById("vmax_mode").value;
  const controlSelect = document.getElementById("control_mode");
  const controlVariable = document.getElementById("control_variable").value;
  const controlTarget = document.getElementById("control_target").value;
  let controlMode = controlSelect.value;
  const volumeLabel = document.getElementById("working-volume-label");
  const dilutionLabel = document.getElementById("d-parameter-label");
  const srLabel = document.getElementById("sr-parameter-label");
  const setpointLabel = document.getElementById("control-setpoint-label");
  const kcLabel = document.getElementById("control-kc-label");
  const controlSectionDescription = document.getElementById("control-section-description");

  if (volumeLabel) {
    volumeLabel.innerHTML =
      cultureMode === "fedbatch"
        ? "Volumen inicial de operación V<sub>0</sub> (L)"
        : "Volumen de trabajo V<sub>0</sub> (L)";
  }

  syncControlBounds();

  const controlAvailable = cultureMode === "continuous" && ["monod", "haldane"].includes(model);
  if (!controlAvailable && controlMode !== "off") {
    controlSelect.value = "off";
    controlMode = "off";
  }
  const controlActive = controlAvailable && controlMode !== "off";
  const actuator = actuatorMeta(cultureMode, controlTarget);
  const variable = controlledVariableMeta(controlVariable);

  if (dilutionLabel) {
    dilutionLabel.innerHTML = controlActive && controlTarget === "D" ? actuator.baseLabel : "D (h<sup>-1</sup>)";
  }
  if (srLabel) {
    srLabel.innerHTML = controlActive && controlTarget === "S_r"
      ? `${actuator.baseLabel}`
      : "S<sub>r</sub> (sustrato en la alimentación, g/L)";
  }
  if (setpointLabel) {
    setpointLabel.innerHTML = `${variable.setpoint} (${variable.unit})`;
  }
  if (kcLabel) {
    kcLabel.innerHTML = controlTarget === "S_r"
      ? `K<sub>c</sub> ((g/L) / (${variable.unit}))`
      : `K<sub>c</sub> (h<sup>-1</sup> / (${variable.unit}))`;
  }
  if (controlSectionDescription) {
    controlSectionDescription.innerHTML = `Lazo cerrado en quimiostato con error E(t)=${variable.equation} y ${actuator.variable}(t) como variable manipulada.`;
  }

  document.querySelectorAll(".parameter-conditional").forEach((node) => {
    let isActive = true;

    if (node.dataset.models) {
      const modelFlags = node.dataset.models.split(",");
      isActive = modelFlags.includes(model)
        || modelFlags.includes(`product_mode_${productMode}`)
        || modelFlags.includes(`vmax_${vmaxMode}`);
    }

    if (node.dataset.culture) {
      const cultureFlags = node.dataset.culture.split(",");
      isActive = isActive && cultureFlags.includes(cultureMode);
    }

    if (node.dataset.control === "active") {
      isActive = isActive && controlMode !== "off";
    }

    if (node.dataset.controlModes) {
      const allowedModes = node.dataset.controlModes.split(",");
      isActive = isActive && allowedModes.includes(controlMode);
    }

    node.classList.toggle("parameter-hidden", !isActive);
    node.querySelectorAll("input, select").forEach((input) => {
      input.disabled = !isActive;
    });
  });

  // V_final metric card: only visible in fed-batch
  const vCard = document.getElementById("final-v-card");
  if (vCard) {
    vCard.classList.toggle("parameter-hidden", cultureMode !== "fedbatch");
  }

  const controlCard = document.getElementById("control-output-card");
  const controlPlotCard = document.getElementById("control-plot-card");
  if (controlCard) controlCard.classList.toggle("parameter-hidden", !controlActive);
  if (controlPlotCard) controlPlotCard.classList.toggle("parameter-hidden", !controlActive);

  const controlOutputLabel = document.getElementById("control-output-label");
  const controlPlotTitle = document.getElementById("control-plot-title");
  const controlPlotDescription = document.getElementById("control-plot-description");
  if (controlOutputLabel) controlOutputLabel.textContent = `${actuator.label} final`;
  if (controlPlotTitle) controlPlotTitle.textContent = `Seguimiento de ${variable.label}`;
  if (controlPlotDescription) {
    const controlMeta = controlModeMeta(controlMode, actuator);
    controlPlotDescription.textContent =
      `Ley activa: ${controlMeta.label}. La simulacion usa E(t)=${variable.key}(t)-${variable.setpoint} y limita ${actuator.variable}(t) entre los valores minimo y maximo configurados.`;
  }

  updateControlText(model, cultureMode);
}

function updateCultureText(model, productMode, cultureMode) {
  const hasDeathTerm = model === "monod_cell_death";
  const hasDilution  = cultureMode === "fedbatch" || cultureMode === "continuous";
  const controlDrivenDilution = cultureMode === "continuous" && controlIsActive(cultureMode);
  const controlTarget = document.getElementById("control_target").value;
  const dilutionTerm =
    cultureMode === "fedbatch"
      ? `<span class="frac"><span class="top">F</span><span class="bottom">V</span></span>`
      : controlDrivenDilution
        ? (controlTarget === "D" ? "D(t)" : "D")
        : "D";
  const feedSubstrateTerm =
    cultureMode === "continuous" && controlDrivenDilution && controlTarget === "S_r"
      ? "S<sub>r</sub>(t)"
      : "S<sub>r</sub>";

  // System title
  const titleEl = document.getElementById("system-title");
  if (titleEl) titleEl.textContent = cultureMeta[cultureMode].systemTitle;

  // Biomass balance
  let biomassHtml = `<span class="derivative">dX/dt</span> = `;
  if (hasDilution && hasDeathTerm) {
    biomassHtml += `(μ &minus; k<sub>d</sub> &minus; ${dilutionTerm})X`;
  } else if (hasDilution) {
    biomassHtml += `(μ &minus; ${dilutionTerm})X`;
  } else if (hasDeathTerm) {
    biomassHtml += "(μ &minus; k<sub>d</sub>)X";
  } else {
    biomassHtml += "μX";
  }
  document.getElementById("biomass-balance").innerHTML = biomassHtml;

  // Substrate balance
  let substrateHtml = `<span class="derivative">dS/dt</span> = &minus;<span class="frac"><span class="top">μX</span><span class="bottom">Y<sub>x/s</sub></span></span>`;
  if (hasDilution) {
    substrateHtml += ` + ${dilutionTerm}(${feedSubstrateTerm} &minus; S)`;
  }
  document.getElementById("substrate-balance").innerHTML = substrateHtml;

  // Product balance
  let productHtml = `<span class="derivative">dP/dt</span> = `;
  if (productMode === "none" && hasDilution) {
    productHtml += `&minus; ${dilutionTerm}P`;
  } else if (productMode === "none") {
    productHtml += "0";
  } else {
    productHtml += "q<sub>p</sub>X";
    if (hasDilution) {
      productHtml += ` &minus; ${dilutionTerm}P`;
    }
  }
  document.getElementById("product-balance").innerHTML = productHtml;

  // Volume balance (fed-batch only)
  const volEl = document.getElementById("volume-balance");
  if (volEl) {
    volEl.classList.toggle("parameter-hidden", cultureMode !== "fedbatch");
  }
}

function updateControlText(model, cultureMode) {
  const errorEl = document.getElementById("control-error-equation");
  const lawEl = document.getElementById("control-law-equation");
  if (!errorEl || !lawEl) return;

  const active = controlIsActive(cultureMode) && ["monod", "haldane"].includes(model);
  errorEl.classList.toggle("parameter-hidden", !active);
  lawEl.classList.toggle("parameter-hidden", !active);
  if (!active) return;

  const controlMode = document.getElementById("control_mode").value;
  const controlVariable = document.getElementById("control_variable").value;
  const controlTarget = document.getElementById("control_target").value;
  const variable = controlledVariableMeta(controlVariable);
  const actuator = actuatorMeta(cultureMode, controlTarget);
  const controlMeta = controlModeMeta(controlMode, actuator);
  errorEl.innerHTML = `E(t) = ${variable.equation}`;
  lawEl.innerHTML = controlMeta.equation;
}

function updateModelText(model, productMode, cultureMode) {
  const meta = modelMeta[model];
  const modelStatus = document.getElementById("model-status");
  const cultureStatus = document.getElementById("culture-status");
  const heroModelName = document.getElementById("hero-model-name");
  const heroCultureName = document.getElementById("hero-culture-name");

  if (modelStatus) modelStatus.textContent = meta.label;
  if (cultureStatus) cultureStatus.textContent = cultureMeta[cultureMode].label;
  if (heroModelName) heroModelName.textContent = meta.label;
  if (heroCultureName) heroCultureName.textContent = cultureMeta[cultureMode].label;
  document.getElementById("equation-card-title").textContent = meta.cardTitle;
  document.getElementById("equation-label").innerHTML       = meta.equationHtml;
  document.getElementById("equation-description").textContent = meta.description;
  updateCultureText(model, productMode, cultureMode);
  updateControlText(model, cultureMode);
  document.getElementById("product-mode-equation").innerHTML =
    productMode === "none"
      ? "q<sub>p</sub> = 0"
      : productMode === "growth_associated"
        ? "q<sub>p</sub> = αμ"
        : "q<sub>p</sub> = β";
}

function setRuntimeStatus(message, ready = false) {
  const node = document.getElementById("runtime-status");
  if (!node) {
    return;
  }
  node.textContent = message;
  node.classList.toggle("neutral", !ready);
}

function updateInsight(summary, params) {
  let message;
  const { culture_mode, growth_model, mu_max, Ki, S0, kd, Kip, kp } = params;

  if (controlIsActive(culture_mode)) {
    const actuator = actuatorMeta(culture_mode, params.control_target);
    const variable = controlledVariableMeta(params.control_variable);
    const controlMeta = controlModeMeta(params.control_mode, actuator);
    const isIntegralOnly = params.control_mode === "integral" && growth_model === "haldane";
    if (isIntegralOnly) {
      message = `Advertencia: el control integral aislado no puede estabilizar el estado estacionario inestable de Haldane. Se requiere al menos una acción proporcional (PI o PID).`;
    } else {
      const initialActuator = params.control_target === "S_r" ? params.S_r : params.D;
      message = `El lazo cerrado usa ${controlMeta.label} sobre ${actuator.variable}(t) para regular ${variable.label}. La simulacion parte de ${fmt(initialActuator, 3, actuator.unit)} y termina en ${fmt(summary.final_actuator, 3, actuator.unit)}.`;
    }
  } else if (culture_mode === "continuous") {
    if (params.D >= mu_max * 0.9) {
      message = `La tasa de dilución está cerca del lavado (D ≈ μmax). Si D supera μ, la biomasa tenderá a cero.`;
    } else {
      message = `En continuo el sistema tiende a un estado estacionario donde μ = D. El sustrato residual depende de K_s y la cinética elegida.`;
    }
  } else if (culture_mode === "fedbatch") {
    const d0 = params.F / params.V_working;
    const vFinal = summary.final_V != null ? fmt(summary.final_V, 1) : "?";
    const limited = params.vmax_mode === "limited";
    if (limited && params.V_working >= params.V_max) {
      message = `El volumen inicial (${fmt(params.V_working, 1)} L) ya alcanza el Vmax del reactor (${fmt(params.V_max, 1)} L). No hay espacio para alimentar.`;
    } else if (d0 > mu_max * 0.5) {
      message = `La dilución inicial (F/V₀ = ${fmt(d0, 3)} h⁻¹) es alta. La alimentación puede superar la capacidad de crecimiento al inicio.`;
    } else if (limited) {
      message = `El fed-batch alimenta sustrato hasta el límite del reactor (${fmt(params.V_max, 1)} L). El volumen llegó a ${vFinal} L al final de la simulación.`;
    } else {
      message = `El fed-batch extiende la fase productiva reponiendo sustrato. El volumen crece de ${fmt(params.V_working, 1)} a ${vFinal} L.`;
    }
  } else if (growth_model === "haldane" && S0 > Ki) {
    message = "El sistema arranca en una zona de inhibición por sustrato. Más sustrato no implica necesariamente más crecimiento.";
  } else if (growth_model === "product_competitive") {
    message = "El producto acumulado aumenta la K_s aparente. El cultivo se comporta como si perdiera afinidad por el sustrato.";
  } else if (growth_model === "product_noncompetitive") {
    message = "El producto acumulado reduce la μ_max efectiva. Aun con sustrato disponible, la capacidad de crecer cae.";
  } else if (growth_model === "product_linear") {
    message = "La inhibición crece proporcionalmente con P. El modelo predice anulación del crecimiento cuando P alcanza 1/k_p.";
  } else if (growth_model === "product_exponential") {
    message = "La inhibición por producto es progresiva y asintótica: la tasa cae de forma exponencial conforme aumenta P.";
  } else if (growth_model === "monod_cell_death" && kd >= mu_max * 0.35) {
    message = "El término de muerte celular compite fuertemente con el crecimiento. La biomasa neta puede frenarse aun con sustrato disponible.";
  } else if (summary.depletion_time !== null) {
    message = `El sustrato cae a niveles casi agotados cerca de t=${fmt(summary.depletion_time, 2, " h")}.`;
  } else {
    message = "La tasa específica queda dominada por la relación entre μmax, Ks y la acumulación de producto en el lote.";
  }
  const insightNode = document.getElementById("insight-text");
  if (insightNode) {
    insightNode.textContent = message;
  }
}

function updateMetrics(summary) {
  document.getElementById("final-x").textContent = fmt(summary.final_X, 3, " g/L");
  document.getElementById("final-s").textContent = fmt(summary.final_S, 3, " g/L");
  document.getElementById("final-p").textContent = fmt(summary.final_P, 3, " g/L");
  document.getElementById("peak-mu").textContent = fmt(summary.peak_mu, 3, " h⁻¹");
  document.getElementById("depletion-time").textContent =
    summary.depletion_time === null ? "No agotado" : fmt(summary.depletion_time, 2, " h");
  const vEl = document.getElementById("final-v");
  if (vEl && summary.final_V !== null && summary.final_V !== undefined) {
    vEl.textContent = fmt(summary.final_V, 2, " L");
  }
  const controlOutput = document.getElementById("control-output");
  if (controlOutput) {
    const actuator = actuatorMeta(
      document.getElementById("culture_mode").value,
      document.getElementById("control_target").value,
    );
    controlOutput.textContent =
      summary.final_actuator === null || summary.final_actuator === undefined
        ? "-"
        : fmt(summary.final_actuator, 3, actuator.unit);
  }
}

function computeAxisRange(values, { includeZero = false, minPad = 0.1, padRatio = 0.12 } = {}) {
  const finiteValues = values.filter((value) => Number.isFinite(value));
  if (finiteValues.length === 0) {
    return undefined;
  }

  let min = Math.min(...finiteValues);
  let max = Math.max(...finiteValues);

  if (includeZero) {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }

  const span = max - min;
  const pad = Math.max(span * padRatio, minPad);

  if (span < 1e-9) {
    return [min - pad, max + pad];
  }

  return [min - pad, max + pad];
}

// ── Shared plot palette (consistent across all charts) ───────────────────────
const C = {
  biomass:   "#0d7c66",  // teal  — X, dX/dt
  substrate: "#ee8b42",  // amber — S, dS/dt
  product:   "#4285f4",  // blue  — P, dP/dt, F
  kinetics:  "#9a3d57",  // rose  — μ, qp, D
  volume:    "#795548",  // brown — V
};

function isNarrow() { return window.innerWidth < 680; }

/** Base layout shared by every plot. */
function basePlotLayout() {
  const n = isNarrow();
  return {
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor:  "rgba(0,0,0,0)",
    margin: { l: n ? 46 : 58, r: n ? 90 : 222, t: 18, b: n ? 44 : 50 },
    font:   { family: "IBM Plex Sans, sans-serif", size: n ? 10 : 11, color: "#1f2a1f" },
    legend: {
      orientation: "h",
      y: n ? -0.30 : 1.12,
      x: 0,
      font: { size: n ? 9 : 11 },
      bgcolor: "rgba(0,0,0,0)",
      itemsizing: "constant",
    },
  };
}

/** Shared x-axis (time). */
function xAxisCfg(extra = {}) {
  return {
    title: "t (h)",
    gridcolor: "rgba(31,42,31,0.08)",
    linecolor: "rgba(31,42,31,0.15)",
    automargin: true,
    ...extra,
  };
}

/** Primary (left) y-axis. */
function leftAxisCfg(title, color, extra = {}) {
  return {
    title,
    gridcolor: "rgba(31,42,31,0.08)",
    linecolor: "rgba(31,42,31,0.15)",
    automargin: true,
    titlefont: { color },
    tickfont:  { color },
    ...extra,
  };
}

/**
 * Secondary (right) y-axis.
 * desktopShift: extra px offset on wide screens (0 = inner, 68 = outer).
 */
function rightAxisCfg(title, color, desktopShift, extra = {}) {
  const n = isNarrow();
  const axis = {
    title,
    overlaying:    "y",
    anchor:        "free",
    side:          "right",
    showgrid:      false,
    autoshift:     true,
    automargin:    true,
    title_standoff: n ? 5 : 10,
    titlefont:     { color },
    tickfont:      { color },
    ...extra,
  };
  if (!n) axis.shift = desktopShift;
  return axis;
}

const PLOT_CONFIG = { responsive: true, displayModeBar: false };

// ── Chart 1 — Concentration time series ──────────────────────────────────────
function renderTimeSeries(series) {
  const productRange = computeAxisRange(series.P,  { minPad: 0.25 });
  const muRange      = computeAxisRange(series.mu, { includeZero: true, minPad: 0.05 });

  Plotly.newPlot("time-series-plot", [
    {
      x: series.t, y: series.X,
      name: "X", type: "scatter", mode: "lines",
      line: { color: C.biomass,   width: 2.5 },
    },
    {
      x: series.t, y: series.S,
      name: "S", type: "scatter", mode: "lines",
      line: { color: C.substrate, width: 2.5 },
    },
    {
      x: series.t, y: series.P,
      name: "P", type: "scatter", mode: "lines", yaxis: "y2",
      line: { color: C.product,   width: 2.5 },
    },
    {
      x: series.t, y: series.mu,
      name: "μ", type: "scatter", mode: "lines", yaxis: "y3",
      line: { color: C.kinetics,  width: 2, dash: "dot" },
    },
  ], {
    ...basePlotLayout(),
    xaxis:  xAxisCfg(),
    yaxis:  leftAxisCfg("X, S (g L<sup>−1</sup>)", C.biomass),
    yaxis2: rightAxisCfg("P (g L<sup>−1</sup>)",    C.product,  60,  { range: productRange }),
    yaxis3: rightAxisCfg("μ (h<sup>−1</sup>)",      C.kinetics, 128, { range: muRange }),
  }, PLOT_CONFIG);
}

// ── Chart 2 — Formation rates ─────────────────────────────────────────────────
function renderRatePlot(series) {
  const dPdtRange = computeAxisRange(series.dPdt, { includeZero: true, minPad: 0.05 });
  const qpRange   = computeAxisRange(series.qp,   { includeZero: true, minPad: 0.02 });

  Plotly.newPlot("rate-plot", [
    {
      x: series.t, y: series.dXdt,
      name: "dX/dt", type: "scatter", mode: "lines",
      line: { color: C.biomass,   width: 2.5 },
    },
    {
      x: series.t, y: series.dSdt,
      name: "dS/dt", type: "scatter", mode: "lines",
      line: { color: C.substrate, width: 2.5 },
    },
    {
      x: series.t, y: series.dPdt,
      name: "dP/dt", type: "scatter", mode: "lines", yaxis: "y2",
      line: { color: C.product,   width: 2.5, dash: "dash" },
    },
    {
      x: series.t, y: series.qp,
      name: "q<sub>p</sub>", type: "scatter", mode: "lines", yaxis: "y3",
      line: { color: C.kinetics,  width: 2, dash: "dot" },
    },
  ], {
    ...basePlotLayout(),
    xaxis:  xAxisCfg(),
    yaxis:  leftAxisCfg(
      "dX/dt, dS/dt (g L<sup>−1</sup> h<sup>−1</sup>)", C.biomass,
      { zeroline: true, zerolinecolor: "rgba(31,42,31,0.25)", zerolinewidth: 1.5 },
    ),
    yaxis2: rightAxisCfg(
      "dP/dt (g L<sup>−1</sup> h<sup>−1</sup>)", C.product, 60,
      { range: dPdtRange },
    ),
    yaxis3: rightAxisCfg(
      "q<sub>p</sub> (g<sub>P</sub> g<sub>X</sub><sup>−1</sup> h<sup>−1</sup>)", C.kinetics, 128,
      { range: qpRange },
    ),
  }, PLOT_CONFIG);
}

// ── Chart 3 — Phase portrait X vs S ──────────────────────────────────────────
function renderPhasePlot(series) {
  const xRange = computeAxisRange(series.X, { includeZero: true, minPad: 0.1 });
  const sRange = computeAxisRange(series.S, { includeZero: true, minPad: 0.1 });

  Plotly.newPlot("phase-plot", [
    {
      x: series.X, y: series.S,
      name: "Trayectoria",
      type: "scatter",
      mode: "lines",
      line: { color: C.substrate, width: 2.8 },
    },
    {
      x: [series.X[0]], y: [series.S[0]],
      name: "Inicio",
      type: "scatter",
      mode: "markers",
      marker: {
        color: C.biomass,
        size: 10,
        line: { color: "#ffffff", width: 1.5 },
      },
    },
    {
      x: [series.X[series.X.length - 1]], y: [series.S[series.S.length - 1]],
      name: "Final",
      type: "scatter",
      mode: "markers",
      marker: {
        color: C.kinetics,
        size: 10,
        symbol: "diamond",
        line: { color: "#ffffff", width: 1.5 },
      },
    },
  ], {
    ...basePlotLayout(),
    xaxis: {
      title: "Biomasa X (g L<sup>−1</sup>)",
      gridcolor: "rgba(31,42,31,0.08)",
      linecolor: "rgba(31,42,31,0.15)",
      automargin: true,
      range: xRange,
    },
    yaxis: {
      title: "Sustrato S (g L<sup>−1</sup>)",
      gridcolor: "rgba(31,42,31,0.08)",
      linecolor: "rgba(31,42,31,0.15)",
      automargin: true,
      range: sRange,
    },
  }, PLOT_CONFIG);
}

// ── Chart 3 — Volume, flow and dilution ───────────────────────────────────────
function renderVolumePlot(series) {
  const volumeValues  = Array.isArray(series.V) ? series.V : [];
  const flowRange     = computeAxisRange(series.F,        { includeZero: true, minPad: 0.05 });
  const dilutionRange = computeAxisRange(series.dilution, { includeZero: true, minPad: 0.02 });
  const vMin = Math.min(...volumeValues);
  const vMax = Math.max(...volumeValues);
  const isConstantV = volumeValues.length > 0 && Math.abs(vMax - vMin) < 1e-9;
  const vPad = Math.max(vMax * 0.12, 0.5);

  Plotly.newPlot("volume-plot", [
    {
      x: series.t, y: series.V,
      name: "V", type: "scatter", mode: "lines",
      line: { color: C.volume, width: 2.5 },
      fill: isConstantV ? "none" : "tozeroy",
      fillcolor: "rgba(121,85,72,0.10)",
    },
    {
      x: series.t, y: series.F,
      name: "F", type: "scatter", mode: "lines", yaxis: "y2",
      line: { color: C.product, width: 2.5 },
    },
    {
      x: series.t, y: series.dilution,
      name: "D", type: "scatter", mode: "lines", yaxis: "y3",
      line: { color: C.kinetics, width: 2.5, dash: "dot" },
    },
  ], {
    ...basePlotLayout(),
    xaxis:  xAxisCfg(),
    yaxis:  leftAxisCfg("V (L)", C.volume, isConstantV
      ? { range: [Math.max(0, vMin - vPad), vMax + vPad] }
      : { rangemode: "tozero" },
    ),
    yaxis2: rightAxisCfg("F (L h<sup>−1</sup>)", C.product,  60,  { range: flowRange }),
    yaxis3: rightAxisCfg("D (h<sup>−1</sup>)",   C.kinetics, 128, { range: dilutionRange }),
  }, PLOT_CONFIG);
}

function renderControlPlot(series, params) {
  if (!controlIsActive(params.culture_mode)) {
    return;
  }

  const variable = controlledVariableMeta(params.control_variable);
  const actuator = actuatorMeta(params.culture_mode, params.control_target);
  const actuatorRange = computeAxisRange(series.actuator, { includeZero: true, minPad: 0.02 });

  Plotly.newPlot("control-plot", [
    {
      x: series.t, y: series.controlled,
      name: variable.label, type: "scatter", mode: "lines",
      line: { color: C.biomass, width: 2.5 },
    },
    {
      x: series.t, y: series.setpoint,
      name: variable.setpoint, type: "scatter", mode: "lines",
      line: { color: C.kinetics, width: 2, dash: "dash" },
    },
    {
      x: series.t, y: series.actuator,
      name: actuator.variable, type: "scatter", mode: "lines", yaxis: "y2",
      line: { color: C.product, width: 2.5 },
    },
  ], {
    ...basePlotLayout(),
    xaxis: xAxisCfg(),
    yaxis: leftAxisCfg(`${variable.label} (${variable.unit})`, C.biomass),
    yaxis2: rightAxisCfg(`${actuator.variable} (${actuator.unit.trim()})`, C.product, 60, { range: actuatorRange }),
  }, PLOT_CONFIG);
}

async function runSimulation() {
  if (!isReady) {
    return;
  }
  const params = collectParams();
  setRuntimeStatus("Ejecutando simulación...", false);
  const raw = await pyodide.globals.get("run_simulation")(JSON.stringify(params));
  const result = JSON.parse(raw);
  updateMetrics(result.summary);
  updateInsight(result.summary, params);
  renderTimeSeries(result.series);
  renderPhasePlot(result.series);
  renderVolumePlot(result.series);
  renderControlPlot(result.series, params);
  renderStabilityLive(params);
  setRuntimeStatus("Pyodide listo", true);
}

async function initPyodideApp() {
  syncOutputs();
  enforceVolumeConstraint();
  syncControlBounds();
  updateReactorMode(document.getElementById("culture_mode").value);
  setRuntimeStatus("Cargando runtime de Python...", false);
  pyodide = await loadPyodide();
  const response = await fetch("./simulator.py");
  const source = await response.text();
  pyodide.runPython(source);
  isReady = true;
  setRuntimeStatus("Pyodide listo", true);
  updateConditionalControls();
  updateModelText(
    document.getElementById("growth_model").value,
    document.getElementById("product_mode").value,
    document.getElementById("culture_mode").value,
  );
  runSimulation();
}

// ── Reactor diagram ───────────────────────────────────────────────────────────
function updateReactorMode(mode) {
  const svg = document.getElementById("reactor-svg");
  const eq  = document.getElementById("r-eq-text");
  if (!svg) return;
  svg.classList.remove("mode-batch", "mode-fedbatch", "mode-continuous");
  svg.classList.add(`mode-${mode}`);
  if (eq) {
    const controlledContinuous = mode === "continuous" && controlIsActive(mode);
    const controlTarget = document.getElementById("control_target").value;
    const labels = {
      batch:      "Sin flujos \xB7 V constante",
      fedbatch:   "dV/dt = F \xB7 D(t) = F/V(t) decrece",
      continuous: controlledContinuous
        ? (controlTarget === "S_r"
          ? "Fin = Fout \xB7 D constante, S_r(t) ajustada por control"
          : "Fin = Fout \xB7 D(t) ajustada por control")
        : "Fin = Fout \xB7 D = F/V = cte.",
    };
    eq.textContent = labels[mode] ?? "";
  }
}

// Enforce V_max >= V_working so the reactor can never start above its own capacity
function enforceVolumeConstraint() {
  const vwInput = document.getElementById("V_working");
  const vmInput = document.getElementById("V_max");
  if (!vwInput || !vmInput) return;
  const vw = Number(vwInput.value);
  vmInput.min = vw;
  if (Number(vmInput.value) < vw) {
    vmInput.value = vw;
  }
}

function handleControlChange() {
  updateConditionalControls();
  updateReactorMode(document.getElementById("culture_mode").value);
  syncOutputs();
  debouncedRun();
}

for (const id of controls) {
  const input = document.getElementById(id);
  input.addEventListener("input", () => {
    clampNumericInput(id);
    if (id === "V_working" || id === "V_max") enforceVolumeConstraint();
    if (id === "control_min" || id === "control_max") syncControlBounds();
    syncOutputs();
    debouncedRun();
  });
  input.addEventListener("blur", () => {
    clampNumericInput(id);
    if (id === "V_working" || id === "V_max") enforceVolumeConstraint();
    if (id === "control_min" || id === "control_max") syncControlBounds();
    syncOutputs();
    debouncedRun();
  });
}

document.getElementById("growth_model").addEventListener("input", () => {
  updateConditionalControls();
  updateModelText(
    document.getElementById("growth_model").value,
    document.getElementById("product_mode").value,
    document.getElementById("culture_mode").value,
  );
  debouncedRun();
});

document.getElementById("product_mode").addEventListener("input", () => {
  updateConditionalControls();
  updateModelText(
    document.getElementById("growth_model").value,
    document.getElementById("product_mode").value,
    document.getElementById("culture_mode").value,
  );
  debouncedRun();
});

document.getElementById("vmax_mode").addEventListener("input", () => {
  updateConditionalControls();
  debouncedRun();
});

document.getElementById("culture_mode").addEventListener("input", () => {
  const mode = document.getElementById("culture_mode").value;
  updateConditionalControls();
  updateReactorMode(mode);
  updateModelText(
    document.getElementById("growth_model").value,
    document.getElementById("product_mode").value,
    mode,
  );
  debouncedRun();
});

document.getElementById("control_mode").addEventListener("input", handleControlChange);
document.getElementById("control_variable").addEventListener("input", handleControlChange);
document.getElementById("control_target").addEventListener("input", handleControlChange);

// ── Guide section toggle ──────────────────────────────────────────────────────
(function () {
  const banner = document.getElementById("guide-banner");
  const panel  = document.getElementById("guide-panel");
  const label  = banner.querySelector(".guide-action-label");

  function toggle() {
    const open = panel.classList.toggle("open");
    banner.setAttribute("aria-expanded", open);
    panel.setAttribute("aria-hidden", !open);
    label.textContent = open ? "Cerrar guía" : "Abrir guía";
  }

  banner.addEventListener("click", toggle);
  banner.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
  });
})();

// ── Stability analysis section toggle ────────────────────────────────────────
(function () {
  const banner = document.getElementById("stability-banner");
  const panel  = document.getElementById("stability-panel");
  const label  = banner.querySelector(".stability-banner-action span");

  function toggle() {
    const open = banner.getAttribute("aria-expanded") !== "true";
    banner.setAttribute("aria-expanded", open);
    panel.setAttribute("aria-hidden", !open);
    label.textContent = open ? "Cerrar análisis" : "Abrir análisis";
  }

  banner.addEventListener("click", toggle);
  banner.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
  });
})();

// ── Stability analysis computations ──────────────────────────────────────────

function muMonodPrime(s, muMax, ks) {
  const d = ks + s;
  return muMax * ks / (d * d);
}

function muHaldanePrime(s, muMax, ks, ki) {
  const denom = ks + s + s * s / ki;
  return muMax * (ks - s * s / ki) / (denom * denom);
}

function computeStabilityAnalysis(params) {
  const mode  = params.culture_mode;
  const model = params.growth_model;
  const canonicalLoop = params.control_variable === "S" && params.control_target === "D";

  if (mode !== "continuous" || !["monod", "haldane"].includes(model) || !canonicalLoop) {
    return null;
  }

  const { mu_max, Ks, Ki, Yxs, D, S_r } = params;
  const dHat = D;
  const proportionalClosedLoop = params.control_mode === "proportional";

  // Steady-state substrate from μ(Ŝ) = D̂
  // For Monod: Ŝ = Ks * D / (mu_max - D)
  // For Haldane: solve numerically (two roots possible)
  let ssSolutions = [];

  if (model === "monod") {
    if (mu_max <= dHat) return null;
    const sHat = Ks * dHat / (mu_max - dHat);
    if (sHat > 0 && sHat < S_r) {
      ssSolutions = [{ s: sHat, branch: "única" }];
    }
  } else {
    // Haldane: μmax*S / (Ks + S + S²/Ki) = D → quadratic in S
    // D*S²/Ki + D*Ks + D*S - μmax*S = 0
    // D/Ki * S² + (D - μmax)*S + D*Ks = 0
    const a = dHat / Ki;
    const b = dHat - mu_max;
    const c = dHat * Ks;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sqrtDisc = Math.sqrt(disc);
    const s1 = (-b - sqrtDisc) / (2 * a);
    const s2 = (-b + sqrtDisc) / (2 * a);
    if (s1 > 0 && s1 < S_r) ssSolutions.push({ s: s1, branch: "SS₁ (bajo S)" });
    if (s2 > 0 && s2 < S_r && Math.abs(s2 - s1) > 0.001) {
      ssSolutions.push({ s: s2, branch: "SS₂ (alto S)" });
    }
  }

  if (ssSolutions.length === 0) return null;

  return ssSolutions.map(({ s: sHat, branch }) => {
    const xHat = (S_r - sHat) * Yxs;
    if (xHat <= 0) return null;

    const muPrime = model === "monod"
      ? muMonodPrime(sHat, mu_max, Ks)
      : muHaldanePrime(sHat, mu_max, Ks, Ki);

    // Open-loop A matrix
    const a11 = 0;
    const a12 = xHat * muPrime;
    const a21 = -dHat / Yxs;
    const a22 = -dHat - (xHat / Yxs) * muPrime;

    // B vector
    const b1 = -xHat;
    const b2 = S_r - sHat;

    // Open-loop eigenvalues
    const trA  = a11 + a22;
    const detA = a11 * a22 - a12 * a21;
    const discA = trA * trA - 4 * detA;
    let eigA;
    if (discA >= 0) {
      eigA = [(trA - Math.sqrt(discA)) / 2, (trA + Math.sqrt(discA)) / 2].sort((a, b) => a - b);
    } else {
      const re = trA / 2;
      const im = Math.sqrt(-discA) / 2;
      eigA = [{ re, im: -im }, { re, im }];
    }
    const olStable = trA < 0 && detA > 0;

    // Control active?
    const controlActive = controlIsActive(params.culture_mode) && canonicalLoop;
    const kc = params.control_kc;

    let acl11 = null, acl12 = null, acl21 = null, acl22 = null;
    let trAcl = null, detAcl = null, discAcl = null, eigAcl = null, clStable = null;
    let kcCritTr = null, kcCritDet = null, kcCrit = null;
    let ev1 = null, ev2 = null;

    if (controlActive && proportionalClosedLoop) {
      // Closed-loop A_cl = A + B*K, K = [0, Kc]
      acl11 = a11;
      acl12 = a12 + b1 * kc;
      acl21 = a21;
      acl22 = a22 + b2 * kc;

      trAcl  = acl11 + acl22;
      detAcl = acl11 * acl22 - acl12 * acl21;
      discAcl = trAcl * trAcl - 4 * detAcl;
      if (discAcl >= 0) {
        eigAcl = [(trAcl - Math.sqrt(discAcl)) / 2, (trAcl + Math.sqrt(discAcl)) / 2].sort((a, b) => a - b);
      } else {
        const re = trAcl / 2;
        const im = Math.sqrt(-discAcl) / 2;
        eigAcl = [{ re, im: -im }, { re, im }];
      }
      clStable = trAcl < 0 && detAcl > 0;

      // Stability threshold: Kc must satisfy tr(Acl)<0 AND det(Acl)>0
      // tr: a22 + b2*Kc < 0  →  Kc < -a22/b2
      // det: -(a12 + b1*Kc) > 0  →  Kc < -a12/b1 = mu'(Shat)
      kcCritTr  = (b2 !== 0) ? (-a22 / b2) : null;
      kcCritDet = (b1 !== 0) ? (-a12 / b1) : null;
      kcCrit = (kcCritTr !== null && kcCritDet !== null)
        ? Math.min(kcCritTr, kcCritDet)
        : (kcCritDet ?? kcCritTr);

      if (discAcl >= 0) {
        const lambda1 = eigAcl[0];
        const lambda2 = eigAcl[1];
        if (Math.abs(acl12) > 1e-12) {
          const r1 = -(acl11 - lambda1) / acl12;
          const r2 = -(acl11 - lambda2) / acl12;
          ev1 = { x: 1, s: r1 };
          ev2 = { x: 1, s: r2 };
        }
      }
    }

    return {
      branch, sHat, xHat, muPrime,
      a11, a12, a21, a22, b1, b2,
      trA, detA, eigA, olStable,
      acl11, acl12, acl21, acl22,
      trAcl, detAcl, eigAcl, clStable,
      kcCrit, kcCritTr, kcCritDet,
      ev1, ev2,
      controlActive, proportionalClosedLoop, kc,
    };
  }).filter(Boolean);
}

function fmtEig(eig) {
  if (typeof eig === "object" && "re" in eig) {
    const sign = eig.im >= 0 ? "+" : "−";
    return `${eig.re.toFixed(4)} ${sign} ${Math.abs(eig.im).toFixed(4)}i h⁻¹`;
  }
  return `${eig.toFixed(4)} h⁻¹`;
}

function fmtEigTau(eig) {
  if (typeof eig === "object" && "re" in eig) {
    if (eig.re === 0) return "∞";
    return `τ = ${(1 / Math.abs(eig.re)).toFixed(2)} h`;
  }
  if (eig >= 0) return "inestable";
  return `τ = ${(1 / Math.abs(eig)).toFixed(2)} h`;
}

function renderStabilityLive(params) {
  const container = document.getElementById("stability-live-content");
  if (!container) return;

  const results = computeStabilityAnalysis(params);

  if (!results || results.length === 0) {
    const canonicalLoop = params.control_variable === "S" && params.control_target === "D";
    container.innerHTML = canonicalLoop
      ? `<p class="stability-no-control">
          Activa el modo continuo con cinética de Monod o Haldane para ver los cálculos en tiempo real.
        </p>`
      : `<p class="stability-no-control">
          El análisis local de lazo cerrado mostrado aquí está derivado para error en S y actuador D. Con la configuración actual, la tarjeta conserva solo esa referencia teórica.
        </p>`;
    return;
  }

  container.innerHTML = results.map((r) => {
    const olStatus = r.olStable
      ? `<div class="stability-verdict stable">&#10003; Lazo abierto: estable — tr(A) = ${r.trA.toFixed(4)}, det(A) = ${r.detA.toFixed(4)}</div>`
      : `<div class="stability-verdict unstable">&#9888; Lazo abierto: inestable — tr(A) = ${r.trA.toFixed(4)} &gt; 0 o det(A) = ${r.detA.toFixed(4)} ≤ 0</div>`;

    let clSection = "";
    if (r.controlActive && r.proportionalClosedLoop) {
      const clStatus = r.clStable
        ? `<div class="stability-verdict stable">&#10003; Lazo cerrado: estable con K<sub>c</sub> = ${r.kc.toFixed(4)}</div>`
        : `<div class="stability-verdict unstable">&#9888; Lazo cerrado: inestable con K<sub>c</sub> = ${r.kc.toFixed(4)} — se requiere K<sub>c</sub> &lt; ${r.kcCrit !== null ? r.kcCrit.toFixed(5) : "?"}</div>`;

      let evSection = "";
      if (r.ev1 && r.ev2) {
        evSection = `
          <div class="stability-item" style="grid-column:1/-1">
            <span class="stability-item-label">Eigenvectores (lazo cerrado)</span>
            <span class="stability-item-value" style="font-size:0.88rem">
              v&#x2081; = [1, ${r.ev1.s.toFixed(3)}]&#x1D40; (modo λ&#x2081;)&nbsp;&nbsp;
              v&#x2082; = [1, ${r.ev2.s.toFixed(3)}]&#x1D40; (modo λ&#x2082;)
            </span>
          </div>`;
      }

      clSection = `
        <div style="margin-top:1rem;padding-top:0.8rem;border-top:1px solid var(--md-outline-variant)">
          <div class="stability-item-label" style="margin-bottom:0.6rem">LAZO CERRADO — A<sub>cl</sub> = A + B·K con K<sub>c</sub> = ${r.kc.toFixed(4)}</div>
          <div class="rk-block" style="margin:0.4rem 0 0.6rem;font-size:0.82rem">
            A<sub>cl</sub> =
            [${r.acl11.toFixed(4)}, ${r.acl12.toFixed(4)}; ${r.acl21.toFixed(4)}, ${r.acl22.toFixed(4)}]
          </div>
          <div class="stability-grid">
            <div class="stability-item">
              <span class="stability-item-label">tr(A<sub>cl</sub>)</span>
              <span class="stability-item-value">${r.trAcl.toFixed(5)}</span>
            </div>
            <div class="stability-item">
              <span class="stability-item-label">det(A<sub>cl</sub>)</span>
              <span class="stability-item-value">${r.detAcl.toFixed(5)}</span>
            </div>
            <div class="stability-item">
              <span class="stability-item-label">λ₁ (lazo cerrado)</span>
              <span class="stability-item-value">${fmtEig(r.eigAcl[0])}</span>
            </div>
            <div class="stability-item">
              <span class="stability-item-label">λ₂ (lazo cerrado)</span>
              <span class="stability-item-value">${fmtEig(r.eigAcl[1])}</span>
            </div>
            ${r.kcCrit !== null ? `
            <div class="stability-item" style="grid-column:1/-1">
              <span class="stability-item-label">K<sub>c</sub> crítico (condición más restrictiva)</span>
              <span class="stability-item-value">${r.kcCrit.toFixed(5)} h⁻¹·(g/L)⁻¹</span>
            </div>` : ""}
            ${evSection}
          </div>
          ${clStatus}
        </div>`;
    } else if (r.controlActive) {
      clSection = `<p class="stability-no-control" style="margin-top:0.8rem">
        El análisis de lazo cerrado mostrado aquí corresponde al caso proporcional con error en S y actuador D. Con ${controlModeMeta(params.control_mode, actuatorMeta(params.culture_mode, params.control_target)).label}, esta tarjeta conserva el análisis de lazo abierto.
      </p>`;
    } else {
      clSection = `<p class="stability-no-control" style="margin-top:0.8rem">
        Activa el control proporcional para ver el análisis de lazo cerrado y el valor crítico de K<sub>c</sub>.
      </p>`;
    }

    return `
      <div style="margin-bottom:1.5rem;padding-bottom:1rem;border-bottom:1px solid var(--md-outline-variant)">
        <div class="stability-item-label" style="margin-bottom:0.6rem">ESTADO ESTACIONARIO: ${r.branch}</div>
        <div class="stability-grid">
          <div class="stability-item">
            <span class="stability-item-label">X̂ (g/L)</span>
            <span class="stability-item-value">${r.xHat.toFixed(4)}</span>
          </div>
          <div class="stability-item">
            <span class="stability-item-label">Ŝ (g/L)</span>
            <span class="stability-item-value">${r.sHat.toFixed(4)}</span>
          </div>
          <div class="stability-item">
            <span class="stability-item-label">μ'(Ŝ) (h⁻¹·L/g)</span>
            <span class="stability-item-value">${r.muPrime.toFixed(6)}</span>
          </div>
          <div class="stability-item">
            <span class="stability-item-label">a₁₂ = X̂·μ'(Ŝ)</span>
            <span class="stability-item-value">${r.a12.toFixed(5)}</span>
          </div>
          <div class="stability-item">
            <span class="stability-item-label">a₂₂</span>
            <span class="stability-item-value">${r.a22.toFixed(5)}</span>
          </div>
          <div class="stability-item">
            <span class="stability-item-label">tr(A)</span>
            <span class="stability-item-value">${r.trA.toFixed(5)}</span>
          </div>
          <div class="stability-item">
            <span class="stability-item-label">det(A)</span>
            <span class="stability-item-value">${r.detA.toFixed(5)}</span>
          </div>
          <div class="stability-item">
            <span class="stability-item-label">λ₁ (lazo abierto)</span>
            <span class="stability-item-value">${fmtEig(r.eigA[0])}</span>
          </div>
          <div class="stability-item">
            <span class="stability-item-label">λ₂ (lazo abierto)</span>
            <span class="stability-item-value">${fmtEig(r.eigA[1])}</span>
          </div>
        </div>
        ${olStatus}
        ${clSection}
      </div>`;
  }).join("");
}

initPyodideApp().catch((error) => {
  console.error(error);
  setRuntimeStatus("Error al inicializar Pyodide", false);
  const insightNode = document.getElementById("insight-text");
  if (insightNode) {
    insightNode.textContent =
      "La app no pudo cargar el runtime de Python. Revisa el acceso a la red o ejecuta desde un servidor local.";
  }
});

// ── Mode chips: segmented culture-mode selector ───────────────────────────────
(function () {
  const chips  = document.querySelectorAll(".mode-chip");
  const select = document.getElementById("culture_mode");
  if (!select) return;

  function syncChips(mode) {
    chips.forEach((chip) => chip.classList.toggle("active", chip.dataset.mode === mode));
  }

  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      select.value = chip.dataset.mode;
      syncChips(chip.dataset.mode);
      select.dispatchEvent(new Event("input", { bubbles: true }));
    });
  });

  // keep chips in sync if the select is ever changed programmatically
  select.addEventListener("input", () => syncChips(select.value));

  syncChips(select.value);
})();

// ── Accordion sections ────────────────────────────────────────────────────────
(function () {
  document.querySelectorAll(".acc-section").forEach((section) => {
    const btn = section.querySelector(".acc-header");
    if (!btn) return;
    btn.addEventListener("click", () => {
      if (section.classList.contains("acc-disabled")) return;
      const willOpen = !section.classList.contains("open");
      section.classList.toggle("open", willOpen);
      btn.setAttribute("aria-expanded", willOpen);
    });
  });
})();

// ── Control accordion: enable/disable based on chemostat + control scheme ─────
function syncControlAccordion() {
  const mode          = document.getElementById("culture_mode").value;
  const controlScheme = document.getElementById("control_mode").value;
  const isEnabled     = mode === "continuous" && controlScheme !== "off";
  const acc           = document.querySelector('[data-acc-id="control"]');
  if (!acc) return;

  const wasDisabled = acc.classList.contains("acc-disabled");
  acc.classList.toggle("acc-disabled", !isEnabled);

  if (!isEnabled && acc.classList.contains("open")) {
    acc.classList.remove("open");
    const btn = acc.querySelector(".acc-header");
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  // Auto-open when control becomes enabled for the first time
  if (isEnabled && wasDisabled) {
    acc.classList.add("open");
    const btn = acc.querySelector(".acc-header");
    if (btn) btn.setAttribute("aria-expanded", "true");
  }
}

document.getElementById("culture_mode").addEventListener("input", syncControlAccordion);
document.getElementById("control_mode").addEventListener("input", syncControlAccordion);
// Initial state (runs after all existing listeners are attached)
setTimeout(syncControlAccordion, 0);
