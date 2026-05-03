from __future__ import annotations

import json
import math


def monod_mu(substrate: float, mu_max: float, ks: float) -> float:
    substrate = max(float(substrate), 0.0)
    denominator = ks + substrate
    if denominator <= 0:
        return 0.0
    return mu_max * substrate / denominator


def haldane_mu(substrate: float, mu_max: float, ks: float, ki: float) -> float:
    substrate = max(float(substrate), 0.0)
    ki = max(float(ki), 1e-9)
    denominator = ks + substrate + (substrate * substrate / ki)
    if denominator <= 0:
        return 0.0
    return mu_max * substrate / denominator


def product_competitive_mu(substrate: float, product: float, mu_max: float, ks: float, kip: float) -> float:
    substrate = max(float(substrate), 0.0)
    product = max(float(product), 0.0)
    kip = max(float(kip), 1e-9)
    denominator = substrate + ks * (1.0 + product / kip)
    if denominator <= 0:
        return 0.0
    return mu_max * substrate / denominator


def product_noncompetitive_mu(substrate: float, product: float, mu_max: float, ks: float, kip: float) -> float:
    substrate = max(float(substrate), 0.0)
    product = max(float(product), 0.0)
    kip = max(float(kip), 1e-9)
    monod = monod_mu(substrate, mu_max, ks)
    return monod * kip / (kip + product)


def product_linear_mu(substrate: float, product: float, mu_max: float, ks: float, kp: float) -> float:
    substrate = max(float(substrate), 0.0)
    product = max(float(product), 0.0)
    kp = max(float(kp), 0.0)
    monod = monod_mu(substrate, mu_max, ks)
    return max(monod * (1.0 - kp * product), 0.0)


def product_exponential_mu(substrate: float, product: float, mu_max: float, ks: float, kp: float) -> float:
    substrate = max(float(substrate), 0.0)
    product = max(float(product), 0.0)
    kp = max(float(kp), 0.0)
    monod = monod_mu(substrate, mu_max, ks)
    return monod * math.exp(-kp * product)


def growth_mu(substrate: float, product: float, params: dict) -> float:
    model = params["growth_model"]
    if model == "haldane":
        return haldane_mu(substrate, params["mu_max"], params["Ks"], params["Ki"])
    if model == "product_competitive":
        return product_competitive_mu(substrate, product, params["mu_max"], params["Ks"], params["Kip"])
    if model == "product_noncompetitive":
        return product_noncompetitive_mu(substrate, product, params["mu_max"], params["Ks"], params["Kip"])
    if model == "product_linear":
        return product_linear_mu(substrate, product, params["mu_max"], params["Ks"], params["kp"])
    if model == "product_exponential":
        return product_exponential_mu(substrate, product, params["mu_max"], params["Ks"], params["kp"])
    return monod_mu(substrate, params["mu_max"], params["Ks"])


def effective_mu_for_biomass(mu: float, params: dict) -> float:
    if params["growth_model"] == "monod_cell_death":
        return mu - params["kd"]
    return mu


def qp_value(mu: float, params: dict) -> float:
    if params["product_mode"] == "none":
        return 0.0
    if params["product_mode"] == "growth_associated":
        return params["alpha"] * mu
    return params["beta"]


def rhs(
    x: float,
    s: float,
    p: float,
    params: dict,
    dilution_rate: float = 0.0,
) -> tuple[float, float, float, float, float]:
    s_r = params.get("S_r", 0.0)
    mu = growth_mu(s, p, params)
    qp = qp_value(mu, params)
    dx_dt = effective_mu_for_biomass(mu, params) * x - dilution_rate * x
    ds_dt = -(mu * x) / params["Yxs"] + dilution_rate * (s_r - s)
    dp_dt = qp * x - dilution_rate * p
    return dx_dt, ds_dt, dp_dt, mu, qp


def control_enabled(params: dict) -> bool:
    return (
        params.get("culture_mode") == "continuous"
        and params.get("growth_model") in {"monod", "haldane"}
        and params.get("control_mode") != "off"
    )


def controlled_variable_value(x: float, s: float, p: float, params: dict) -> float:
    return s


def control_terms(error: float, integral_value: float, derivative_value: float, params: dict) -> tuple[float, float, float]:
    mode = params.get("control_mode")
    kc = params.get("control_kc", 0.0)
    tau_i = max(params.get("control_tau_i", 0.0), 1e-9)
    tau_d = max(params.get("control_tau_d", 0.0), 0.0)

    p_term = kc * error if mode in {"proportional", "pi", "pd", "pid"} else 0.0
    i_term = (kc / tau_i) * integral_value if mode in {"integral", "pi", "pid"} else 0.0
    d_term = kc * tau_d * derivative_value if mode in {"derivative", "pd", "pid"} else 0.0
    return p_term, i_term, d_term


def control_bias_from_initial_condition(
    initial_d0: float,
    error: float,
    integral_value: float,
    derivative_value: float,
    params: dict,
) -> float:
    if not control_enabled(params):
        return initial_d0

    p_term, i_term, d_term = control_terms(error, integral_value, derivative_value, params)
    return initial_d0 - (p_term + i_term + d_term)


def controller_output(
    x: float,
    s: float,
    p: float,
    params: dict,
    integral_value: float = 0.0,
    derivative_value: float = 0.0,
    control_bias: float | None = None,
) -> tuple[float | None, float, float, float, float]:
    mode = params.get("culture_mode")
    if mode == "batch":
        return None, 0.0, 0.0, 0.0, 0.0

    base_value = params.get("D", 0.0) if control_bias is None else control_bias
    error = controlled_variable_value(x, s, p, params) - params.get("control_setpoint", 0.0)

    if not control_enabled(params):
        return base_value, error, 0.0, 0.0, 0.0

    p_term, i_term, d_term = control_terms(error, integral_value, derivative_value, params)
    command = base_value + p_term + i_term + d_term
    lower = min(params.get("control_min", 0.0), params.get("control_max", 0.0))
    upper = max(params.get("control_min", 0.0), params.get("control_max", 0.0))
    return max(lower, min(command, upper)), error, p_term, i_term, d_term


def use_vmax(params: dict) -> bool:
    return params.get("vmax_mode") == "limited"


def effective_fedbatch_flow(commanded_flow: float, params: dict, v: float, dt: float) -> float:
    flow = max(commanded_flow, 0.0)
    if not use_vmax(params):
        return flow

    vmax = max(params.get("V_max", 0.0), 0.0)
    if vmax <= 0.0:
        return flow
    if v >= vmax:
        return 0.0
    if dt <= 0.0:
        return flow
    return min(flow, max(vmax - v, 0.0) / dt)


def flow_rate(commanded_actuator: float | None, params: dict, mode: str, v: float | None, dt: float) -> float:
    if mode == "fedbatch":
        return effective_fedbatch_flow(commanded_actuator or 0.0, params, max(v or 0.0, 0.0), dt)
    if mode == "continuous":
        return max(commanded_actuator or 0.0, 0.0) * max(v or 0.0, 0.0)
    return 0.0


def dilution_rate(commanded_actuator: float | None, params: dict, mode: str, v: float | None, dt: float) -> float:
    if mode == "fedbatch":
        flow = effective_fedbatch_flow(commanded_actuator or 0.0, params, max(v or 0.0, 0.0), dt)
        return flow / max(v or 1.0, 1e-9)
    if mode == "continuous":
        return max(commanded_actuator or 0.0, 0.0)
    return 0.0


def rk4_step(
    x: float,
    s: float,
    p: float,
    params: dict,
    dt: float,
    v: float | None = None,
    commanded_actuator: float | None = None,
) -> tuple[float, float, float, float, float, float, float, float, float | None, float]:
    mode = params.get("culture_mode", "batch")

    if mode == "fedbatch" and v is not None:
        actual_flow = effective_fedbatch_flow(commanded_actuator or 0.0, params, v, dt)
        d1 = actual_flow / max(v, 1e-9)
        d2 = actual_flow / max(v + 0.5 * dt * actual_flow, 1e-9)
        d3 = d2
        d4 = actual_flow / max(v + dt * actual_flow, 1e-9)
        v_next = v + dt * actual_flow
        actuator_value = actual_flow
    elif mode == "continuous":
        d1 = d2 = d3 = d4 = max(commanded_actuator or 0.0, 0.0)
        v_next = v
        actuator_value = d1
    else:
        d1 = d2 = d3 = d4 = 0.0
        v_next = v
        actuator_value = 0.0

    k1x, k1s, k1p, mu1, qp1 = rhs(x, s, p, params, d1)
    k2x, k2s, k2p, mu2, qp2 = rhs(x + 0.5 * dt * k1x, s + 0.5 * dt * k1s, p + 0.5 * dt * k1p, params, d2)
    k3x, k3s, k3p, mu3, qp3 = rhs(x + 0.5 * dt * k2x, s + 0.5 * dt * k2s, p + 0.5 * dt * k2p, params, d3)
    k4x, k4s, k4p, mu4, qp4 = rhs(x + dt * k3x, s + dt * k3s, p + dt * k3p, params, d4)

    next_x = max(x + (dt / 6.0) * (k1x + 2 * k2x + 2 * k3x + k4x), 0.0)
    next_s = max(s + (dt / 6.0) * (k1s + 2 * k2s + 2 * k3s + k4s), 0.0)
    next_p = max(p + (dt / 6.0) * (k1p + 2 * k2p + 2 * k3p + k4p), 0.0)

    avg_mu = (mu1 + 2 * mu2 + 2 * mu3 + mu4) / 6.0
    avg_qp = (qp1 + 2 * qp2 + 2 * qp3 + qp4) / 6.0
    avg_dx = (k1x + 2 * k2x + 2 * k3x + k4x) / 6.0
    avg_ds = (k1s + 2 * k2s + 2 * k3s + k4s) / 6.0
    avg_dp = (k1p + 2 * k2p + 2 * k3p + k4p) / 6.0

    return next_x, next_s, next_p, avg_mu, avg_qp, avg_dx, avg_ds, avg_dp, v_next, actuator_value


def simulate(params: dict) -> dict:
    dt = params["dt"]
    t_final = params["t_final"]
    x = params["X0"]
    s = params["S0"]
    p = params["P0"]
    mode = params.get("culture_mode", "batch")
    v = params.get("V_working", 1.0)

    integral_value = 0.0
    derivative_value = 0.0
    error_prev = controlled_variable_value(x, s, p, params) - params.get("control_setpoint", 0.0)
    control_bias = control_bias_from_initial_condition(params.get("D", 0.0), error_prev, integral_value, derivative_value, params)

    initial_command, initial_error, initial_p_term, initial_i_term, initial_d_term = controller_output(
        x, s, p, params, integral_value, derivative_value, control_bias
    )
    initial_dilution = dilution_rate(initial_command, params, mode, v, dt)
    initial_mu = growth_mu(s, p, params)
    initial_qp = qp_value(initial_mu, params)

    times = [0.0]
    biomass = [x]
    substrate = [s]
    product = [p]
    mu_values = [initial_mu]
    qp_values = [initial_qp]
    growth_rates = [effective_mu_for_biomass(initial_mu, params) * x - initial_dilution * x]
    substrate_rates = [-(initial_mu * x) / params["Yxs"] + initial_dilution * (params.get("S_r", 0.0) - s)]
    product_rates = [initial_qp * x - initial_dilution * p]
    volumes = [v]
    flow_rates = [flow_rate(initial_command, params, mode, v, dt)]
    dilution_rates = [initial_dilution]
    controlled_values = [controlled_variable_value(x, s, p, params)]
    setpoints = [params.get("control_setpoint", 0.0)]
    actuator_values = [initial_command if mode == "continuous" else flow_rates[-1]]
    errors = [initial_error]
    p_terms = [initial_p_term]
    i_terms = [initial_i_term]
    d_terms = [initial_d_term]

    depletion_time = None
    n_steps = int(math.ceil(t_final / dt))

    for step in range(1, n_steps + 1):
        current_time = min(step * dt, t_final)
        step_dt = current_time - times[-1]
        error = controlled_variable_value(x, s, p, params) - params.get("control_setpoint", 0.0)
        if control_enabled(params):
            integral_value = max(min(integral_value + 0.5 * step_dt * (error_prev + error), 100.0), -100.0)
            derivative_value = (error - error_prev) / step_dt if step_dt > 0 else 0.0
        else:
            integral_value = 0.0
            derivative_value = 0.0
        command, _, p_term, i_term, d_term = controller_output(
            x, s, p, params, integral_value, derivative_value, control_bias
        )
        x, s, p, mu, qp, dx_dt, ds_dt, dp_dt, v, actuator_value = rk4_step(
            x, s, p, params, step_dt, v, command
        )
        error_prev = error

        times.append(current_time)
        biomass.append(x)
        substrate.append(s)
        product.append(p)
        mu_values.append(mu)
        qp_values.append(qp)
        growth_rates.append(dx_dt)
        substrate_rates.append(ds_dt)
        product_rates.append(dp_dt)
        volumes.append(v if v is not None else 0.0)

        if mode == "continuous":
            flow_rates.append(flow_rate(actuator_value, params, mode, v, step_dt))
            dilution_rates.append(actuator_value)
        elif mode == "fedbatch":
            flow_rates.append(actuator_value)
            dilution_rates.append(actuator_value / max(volumes[-2], 1e-9))
        else:
            flow_rates.append(0.0)
            dilution_rates.append(0.0)

        controlled_values.append(controlled_variable_value(x, s, p, params))
        setpoints.append(params.get("control_setpoint", 0.0))
        actuator_values.append(actuator_value if mode != "batch" else 0.0)
        errors.append(controlled_values[-1] - setpoints[-1])
        p_terms.append(p_term)
        i_terms.append(i_term)
        d_terms.append(d_term)

        if depletion_time is None and s <= max(0.02 * params["S0"], 0.05):
            depletion_time = current_time

    return {
        "series": {
            "t": times,
            "X": biomass,
            "S": substrate,
            "P": product,
            "mu": mu_values,
            "qp": qp_values,
            "dXdt": growth_rates,
            "dSdt": substrate_rates,
            "dPdt": product_rates,
            "V": volumes,
            "F": flow_rates,
            "dilution": dilution_rates,
            "controlled": controlled_values,
            "setpoint": setpoints,
            "actuator": actuator_values,
            "error": errors,
            "u_p": p_terms,
            "u_i": i_terms,
            "u_d": d_terms,
        },
        "summary": {
            "final_X": biomass[-1],
            "final_S": substrate[-1],
            "final_P": product[-1],
            "peak_mu": max(mu_values),
            "depletion_time": depletion_time,
            "final_V": volumes[-1] if mode == "fedbatch" else None,
            "final_actuator": actuator_values[-1] if mode != "batch" else None,
            "final_error": errors[-1],
        },
    }


def run_simulation(raw_params: str) -> str:
    params = json.loads(raw_params)
    result = simulate(params)
    return json.dumps(result)
