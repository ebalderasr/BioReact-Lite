from __future__ import annotations

import json
import math
from dataclasses import dataclass


@dataclass(frozen=True)
class SimulationState:
    x: float
    s: float
    p: float
    v: float


@dataclass(frozen=True)
class StateDerivative:
    x: float
    s: float
    p: float
    v: float


@dataclass(frozen=True)
class ReactorInputs:
    command: float | None
    dilution: float
    flow: float
    feed_substrate: float
    actuator_value: float


@dataclass(frozen=True)
class ProcessSnapshot:
    mu: float
    qp: float
    rates: StateDerivative


@dataclass(frozen=True)
class ControlMemory:
    integral: float = 0.0
    prev_error: float = 0.0


@dataclass(frozen=True)
class ControlTelemetry:
    command: float | None
    error: float
    p_term: float
    i_term: float
    d_term: float


def monod_mu(substrate: float, mu_max: float, ks: float) -> float:
    substrate = max(float(substrate), 0.0)
    denominator = ks + substrate
    if denominator <= 0.0:
        return 0.0
    return mu_max * substrate / denominator


def haldane_mu(substrate: float, mu_max: float, ks: float, ki: float) -> float:
    substrate = max(float(substrate), 0.0)
    ki = max(float(ki), 1e-9)
    denominator = ks + substrate + (substrate * substrate / ki)
    if denominator <= 0.0:
        return 0.0
    return mu_max * substrate / denominator


def product_competitive_mu(substrate: float, product: float, mu_max: float, ks: float, kip: float) -> float:
    substrate = max(float(substrate), 0.0)
    product = max(float(product), 0.0)
    kip = max(float(kip), 1e-9)
    denominator = substrate + ks * (1.0 + product / kip)
    if denominator <= 0.0:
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


class KineticsModel:
    def mu(self, state: SimulationState, params: dict) -> float:
        raise NotImplementedError

    def biomass_specific_rate(self, state: SimulationState, params: dict, mu: float) -> float:
        return mu

    def qp(self, state: SimulationState, params: dict, mu: float) -> float:
        product_mode = params.get("product_mode", "none")
        if product_mode == "none":
            return 0.0
        if product_mode == "growth_associated":
            return params.get("alpha", 0.0) * mu
        return params.get("beta", 0.0)


class MonodKinetics(KineticsModel):
    def mu(self, state: SimulationState, params: dict) -> float:
        return monod_mu(state.s, params["mu_max"], params["Ks"])


class MonodCellDeathKinetics(MonodKinetics):
    def biomass_specific_rate(self, state: SimulationState, params: dict, mu: float) -> float:
        return mu - params.get("kd", 0.0)


class HaldaneKinetics(KineticsModel):
    def mu(self, state: SimulationState, params: dict) -> float:
        return haldane_mu(state.s, params["mu_max"], params["Ks"], params["Ki"])


class ProductCompetitiveKinetics(KineticsModel):
    def mu(self, state: SimulationState, params: dict) -> float:
        return product_competitive_mu(state.s, state.p, params["mu_max"], params["Ks"], params["Kip"])


class ProductNonCompetitiveKinetics(KineticsModel):
    def mu(self, state: SimulationState, params: dict) -> float:
        return product_noncompetitive_mu(state.s, state.p, params["mu_max"], params["Ks"], params["Kip"])


class ProductLinearKinetics(KineticsModel):
    def mu(self, state: SimulationState, params: dict) -> float:
        return product_linear_mu(state.s, state.p, params["mu_max"], params["Ks"], params["kp"])


class ProductExponentialKinetics(KineticsModel):
    def mu(self, state: SimulationState, params: dict) -> float:
        return product_exponential_mu(state.s, state.p, params["mu_max"], params["Ks"], params["kp"])


class Measurement:
    def value(self, state: SimulationState, params: dict) -> float:
        raise NotImplementedError


class BiomassMeasurement(Measurement):
    def value(self, state: SimulationState, params: dict) -> float:
        return state.x


class SubstrateMeasurement(Measurement):
    def value(self, state: SimulationState, params: dict) -> float:
        return state.s


class ProductMeasurement(Measurement):
    def value(self, state: SimulationState, params: dict) -> float:
        return state.p


class ReactorModel:
    def evaluate(self, state: SimulationState, inputs: ReactorInputs, kinetics: KineticsModel, params: dict) -> ProcessSnapshot:
        raise NotImplementedError


class BatchReactorModel(ReactorModel):
    def evaluate(self, state: SimulationState, inputs: ReactorInputs, kinetics: KineticsModel, params: dict) -> ProcessSnapshot:
        mu = kinetics.mu(state, params)
        qp = kinetics.qp(state, params, mu)
        growth_rate = kinetics.biomass_specific_rate(state, params, mu)
        rates = StateDerivative(
            x=growth_rate * state.x,
            s=-(mu * state.x) / params["Yxs"],
            p=qp * state.x,
            v=0.0,
        )
        return ProcessSnapshot(mu=mu, qp=qp, rates=rates)


class FedBatchReactorModel(ReactorModel):
    def evaluate(self, state: SimulationState, inputs: ReactorInputs, kinetics: KineticsModel, params: dict) -> ProcessSnapshot:
        mu = kinetics.mu(state, params)
        qp = kinetics.qp(state, params, mu)
        growth_rate = kinetics.biomass_specific_rate(state, params, mu)
        dilution = inputs.flow / max(state.v, 1e-9)
        rates = StateDerivative(
            x=growth_rate * state.x - dilution * state.x,
            s=-(mu * state.x) / params["Yxs"] + dilution * (inputs.feed_substrate - state.s),
            p=qp * state.x - dilution * state.p,
            v=inputs.flow,
        )
        return ProcessSnapshot(mu=mu, qp=qp, rates=rates)


class ContinuousReactorModel(ReactorModel):
    def evaluate(self, state: SimulationState, inputs: ReactorInputs, kinetics: KineticsModel, params: dict) -> ProcessSnapshot:
        mu = kinetics.mu(state, params)
        qp = kinetics.qp(state, params, mu)
        growth_rate = kinetics.biomass_specific_rate(state, params, mu)
        rates = StateDerivative(
            x=growth_rate * state.x - inputs.dilution * state.x,
            s=-(mu * state.x) / params["Yxs"] + inputs.dilution * (inputs.feed_substrate - state.s),
            p=qp * state.x - inputs.dilution * state.p,
            v=0.0,
        )
        return ProcessSnapshot(mu=mu, qp=qp, rates=rates)


class ActuatorPolicy:
    def base_command(self, params: dict) -> float | None:
        raise NotImplementedError

    def resolve(self, state: SimulationState, command: float | None, params: dict, dt: float) -> ReactorInputs:
        raise NotImplementedError


class BatchActuatorPolicy(ActuatorPolicy):
    def base_command(self, params: dict) -> float | None:
        return None

    def resolve(self, state: SimulationState, command: float | None, params: dict, dt: float) -> ReactorInputs:
        return ReactorInputs(
            command=None,
            dilution=0.0,
            flow=0.0,
            feed_substrate=params.get("S_r", 0.0),
            actuator_value=0.0,
        )


class FedBatchFlowPolicy(ActuatorPolicy):
    def base_command(self, params: dict) -> float | None:
        return params.get("F", 0.0)

    def resolve(self, state: SimulationState, command: float | None, params: dict, dt: float) -> ReactorInputs:
        flow = effective_fedbatch_flow(command or 0.0, params, state.v, dt)
        dilution = flow / max(state.v, 1e-9)
        return ReactorInputs(
            command=command,
            dilution=dilution,
            flow=flow,
            feed_substrate=params.get("S_r", 0.0),
            actuator_value=flow,
        )


class ContinuousDilutionPolicy(ActuatorPolicy):
    def base_command(self, params: dict) -> float | None:
        return params.get("D", 0.0)

    def resolve(self, state: SimulationState, command: float | None, params: dict, dt: float) -> ReactorInputs:
        dilution = max(command or 0.0, 0.0)
        return ReactorInputs(
            command=command,
            dilution=dilution,
            flow=dilution * max(state.v, 0.0),
            feed_substrate=params.get("S_r", 0.0),
            actuator_value=dilution,
        )


class ContinuousFeedSubstratePolicy(ActuatorPolicy):
    def base_command(self, params: dict) -> float | None:
        return params.get("S_r", 0.0)

    def resolve(self, state: SimulationState, command: float | None, params: dict, dt: float) -> ReactorInputs:
        dilution = max(params.get("D", 0.0), 0.0)
        feed_substrate = max(command or 0.0, 0.0)
        return ReactorInputs(
            command=command,
            dilution=dilution,
            flow=dilution * max(state.v, 0.0),
            feed_substrate=feed_substrate,
            actuator_value=feed_substrate,
        )


class Controller:
    def enabled(self, params: dict) -> bool:
        return False

    def timing(self, params: dict) -> str:
        action = str(params.get("control_action", "")).lower()
        if action == "book":
            return "post_step"
        return params.get("control_timing", "pre_step")

    def initialize(self, state: SimulationState, measured: float, params: dict) -> ControlMemory:
        if self.timing(params) == "post_step":
            return ControlMemory(integral=0.0, prev_error=0.0)
        return ControlMemory(integral=0.0, prev_error=measured - params.get("control_setpoint", 0.0))

    def output(self, measured: float, memory: ControlMemory, params: dict, base_command: float | None) -> ControlTelemetry:
        command = base_command
        if command is None:
            command = 0.0
        return ControlTelemetry(command=command, error=0.0, p_term=0.0, i_term=0.0, d_term=0.0)

    def advance_pre_step(
        self,
        measured: float,
        dt: float,
        memory: ControlMemory,
        params: dict,
        base_command: float | None,
    ) -> tuple[ControlTelemetry, ControlMemory]:
        return self.output(measured, memory, params, base_command), memory

    def advance_post_step(
        self,
        measured: float,
        dt: float,
        memory: ControlMemory,
        params: dict,
        base_command: float | None,
    ) -> tuple[ControlTelemetry, ControlMemory]:
        return self.advance_pre_step(measured, dt, memory, params, base_command)


class PIDController(Controller):
    def enabled(self, params: dict) -> bool:
        return (
            params.get("culture_mode") == "continuous"
            and params.get("growth_model") in {"monod", "haldane"}
            and params.get("control_mode") != "off"
        )

    def output(self, measured: float, memory: ControlMemory, params: dict, base_command: float | None) -> ControlTelemetry:
        command_base = 0.0 if base_command is None else base_command
        error = measured - params.get("control_setpoint", 0.0)

        if not self.enabled(params):
            return ControlTelemetry(command=command_base, error=error, p_term=0.0, i_term=0.0, d_term=0.0)

        derivative = self._derivative(memory, error, 0.0) if self.uses_derivative(params) else 0.0
        p_term, i_term, d_term = control_terms(error, memory.integral, derivative, params)
        command = self._apply_limits(command_base + p_term + i_term + d_term, params)
        return ControlTelemetry(command=command, error=error, p_term=p_term, i_term=i_term, d_term=d_term)

    def advance_pre_step(
        self,
        measured: float,
        dt: float,
        memory: ControlMemory,
        params: dict,
        base_command: float | None,
    ) -> tuple[ControlTelemetry, ControlMemory]:
        error = measured - params.get("control_setpoint", 0.0)
        integral = memory.integral
        derivative = 0.0

        if self.enabled(params):
            integral = self._updated_integral(error, dt, memory, params)
            derivative = self._derivative(memory, error, dt) if self.uses_derivative(params) else 0.0

        next_memory = ControlMemory(integral=integral, prev_error=error)
        command_base = 0.0 if base_command is None else base_command

        if not self.enabled(params):
            return ControlTelemetry(command=command_base, error=error, p_term=0.0, i_term=0.0, d_term=0.0), next_memory

        p_term, i_term, d_term = control_terms(error, integral, derivative, params)
        command = self._apply_limits(command_base + p_term + i_term + d_term, params)
        telemetry = ControlTelemetry(command=command, error=error, p_term=p_term, i_term=i_term, d_term=d_term)
        return telemetry, next_memory

    def advance_post_step(
        self,
        measured: float,
        dt: float,
        memory: ControlMemory,
        params: dict,
        base_command: float | None,
    ) -> tuple[ControlTelemetry, ControlMemory]:
        return self.advance_pre_step(measured, dt, memory, params, base_command)

    def _derivative(self, memory: ControlMemory, error: float, dt: float) -> float:
        if dt <= 0.0:
            return 0.0
        return (error - memory.prev_error) / dt

    def _updated_integral(self, error: float, dt: float, memory: ControlMemory, params: dict) -> float:
        if not self.uses_integral(params) or dt <= 0.0:
            return memory.integral
        if self.timing(params) == "post_step":
            candidate = memory.integral + error * dt
        else:
            candidate = memory.integral + 0.5 * dt * (memory.prev_error + error)
        return max(min(candidate, 100.0), -100.0)

    def uses_integral(self, params: dict) -> bool:
        return params.get("control_mode") in {"integral", "pi", "pid"}

    def uses_derivative(self, params: dict) -> bool:
        return params.get("control_mode") in {"derivative", "pd", "pid"}

    def _apply_limits(self, command: float, params: dict) -> float:
        lower = min(params.get("control_min", 0.0), params.get("control_max", 0.0))
        upper = max(params.get("control_min", 0.0), params.get("control_max", 0.0))
        return max(lower, min(command, upper))


def control_terms(error: float, integral_value: float, derivative_value: float, params: dict) -> tuple[float, float, float]:
    mode = params.get("control_mode")
    kc = params.get("control_kc", 0.0)
    tau_i = max(params.get("control_tau_i", 0.0), 1e-9)
    tau_d = max(params.get("control_tau_d", 0.0), 0.0)

    p_term = kc * error if mode in {"proportional", "pi", "pd", "pid"} else 0.0
    i_term = (kc / tau_i) * integral_value if mode in {"integral", "pi", "pid"} else 0.0
    d_term = kc * tau_d * derivative_value if mode in {"derivative", "pd", "pid"} else 0.0
    return p_term, i_term, d_term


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


def build_kinetics(params: dict) -> KineticsModel:
    model = params["growth_model"]
    if model == "haldane":
        return HaldaneKinetics()
    if model == "product_competitive":
        return ProductCompetitiveKinetics()
    if model == "product_noncompetitive":
        return ProductNonCompetitiveKinetics()
    if model == "product_linear":
        return ProductLinearKinetics()
    if model == "product_exponential":
        return ProductExponentialKinetics()
    if model == "monod_cell_death":
        return MonodCellDeathKinetics()
    return MonodKinetics()


def build_measurement(params: dict) -> Measurement:
    variable = str(params.get("control_variable", "S")).lower()
    if variable == "x":
        return BiomassMeasurement()
    if variable == "p":
        return ProductMeasurement()
    return SubstrateMeasurement()


def build_reactor_model(params: dict) -> ReactorModel:
    mode = params.get("culture_mode", "batch")
    if mode == "fedbatch":
        return FedBatchReactorModel()
    if mode == "continuous":
        return ContinuousReactorModel()
    return BatchReactorModel()


def build_actuator_policy(params: dict) -> ActuatorPolicy:
    mode = params.get("culture_mode", "batch")
    if mode == "fedbatch":
        return FedBatchFlowPolicy()
    if mode == "continuous":
        target = str(params.get("control_target", params.get("control_actuator", "D"))).lower()
        if target in {"sr", "s_r", "feed_substrate"}:
            return ContinuousFeedSubstratePolicy()
        return ContinuousDilutionPolicy()
    return BatchActuatorPolicy()


def build_controller(params: dict) -> Controller:
    return PIDController()


def state_with_derivative(state: SimulationState, derivative: StateDerivative, scale: float) -> SimulationState:
    return SimulationState(
        x=state.x + scale * derivative.x,
        s=state.s + scale * derivative.s,
        p=state.p + scale * derivative.p,
        v=state.v + scale * derivative.v,
    )


def clamp_state(state: SimulationState) -> SimulationState:
    return SimulationState(
        x=max(state.x, 0.0),
        s=max(state.s, 0.0),
        p=max(state.p, 0.0),
        v=max(state.v, 1e-9),
    )


def weighted_average(values: tuple[float, float, float, float]) -> float:
    v1, v2, v3, v4 = values
    return (v1 + 2.0 * v2 + 2.0 * v3 + v4) / 6.0


def rk4_step(
    state: SimulationState,
    params: dict,
    dt: float,
    kinetics: KineticsModel,
    reactor: ReactorModel,
    inputs: ReactorInputs,
) -> tuple[SimulationState, dict]:
    s1 = reactor.evaluate(state, inputs, kinetics, params)
    state2 = state_with_derivative(state, s1.rates, 0.5 * dt)
    s2 = reactor.evaluate(state2, inputs, kinetics, params)
    state3 = state_with_derivative(state, s2.rates, 0.5 * dt)
    s3 = reactor.evaluate(state3, inputs, kinetics, params)
    state4 = state_with_derivative(state, s3.rates, dt)
    s4 = reactor.evaluate(state4, inputs, kinetics, params)

    next_state = clamp_state(
        SimulationState(
            x=state.x + dt * weighted_average((s1.rates.x, s2.rates.x, s3.rates.x, s4.rates.x)),
            s=state.s + dt * weighted_average((s1.rates.s, s2.rates.s, s3.rates.s, s4.rates.s)),
            p=state.p + dt * weighted_average((s1.rates.p, s2.rates.p, s3.rates.p, s4.rates.p)),
            v=state.v + dt * weighted_average((s1.rates.v, s2.rates.v, s3.rates.v, s4.rates.v)),
        )
    )

    diagnostics = {
        "mu": weighted_average((s1.mu, s2.mu, s3.mu, s4.mu)),
        "qp": weighted_average((s1.qp, s2.qp, s3.qp, s4.qp)),
        "dXdt": weighted_average((s1.rates.x, s2.rates.x, s3.rates.x, s4.rates.x)),
        "dSdt": weighted_average((s1.rates.s, s2.rates.s, s3.rates.s, s4.rates.s)),
        "dPdt": weighted_average((s1.rates.p, s2.rates.p, s3.rates.p, s4.rates.p)),
    }
    return next_state, diagnostics


def growth_mu(substrate: float, product: float, params: dict) -> float:
    state = SimulationState(x=0.0, s=substrate, p=product, v=max(params.get("V_working", 1.0), 1e-9))
    return build_kinetics(params).mu(state, params)


def effective_mu_for_biomass(mu: float, params: dict) -> float:
    if params["growth_model"] == "monod_cell_death":
        return mu - params.get("kd", 0.0)
    return mu


def qp_value(mu: float, params: dict) -> float:
    product_mode = params.get("product_mode", "none")
    if product_mode == "none":
        return 0.0
    if product_mode == "growth_associated":
        return params.get("alpha", 0.0) * mu
    return params.get("beta", 0.0)


def rhs(
    x: float,
    s: float,
    p: float,
    params: dict,
    dilution_rate: float = 0.0,
) -> tuple[float, float, float, float, float]:
    state = SimulationState(x=x, s=s, p=p, v=max(params.get("V_working", 1.0), 1e-9))
    kinetics = build_kinetics(params)
    mu = kinetics.mu(state, params)
    qp = kinetics.qp(state, params, mu)
    dx_dt = kinetics.biomass_specific_rate(state, params, mu) * x - dilution_rate * x
    ds_dt = -(mu * x) / params["Yxs"] + dilution_rate * (params.get("S_r", 0.0) - s)
    dp_dt = qp * x - dilution_rate * p
    return dx_dt, ds_dt, dp_dt, mu, qp


def control_enabled(params: dict) -> bool:
    return build_controller(params).enabled(params)


def controlled_variable_value(x: float, s: float, p: float, params: dict) -> float:
    state = SimulationState(x=x, s=s, p=p, v=max(params.get("V_working", 1.0), 1e-9))
    return build_measurement(params).value(state, params)


def control_bias(params: dict) -> float:
    return build_actuator_policy(params).base_command(params) or 0.0


def controller_output(
    x: float,
    s: float,
    p: float,
    params: dict,
    integral_value: float = 0.0,
    derivative_value: float = 0.0,
    d_hat: float | None = None,
) -> tuple[float | None, float, float, float, float]:
    mode = params.get("culture_mode")
    if mode == "batch":
        return None, 0.0, 0.0, 0.0, 0.0

    measurement = build_measurement(params)
    controller = build_controller(params)
    policy = build_actuator_policy(params)
    base_command = policy.base_command(params) if d_hat is None else d_hat
    measured = measurement.value(SimulationState(x=x, s=s, p=p, v=max(params.get("V_working", 1.0), 1e-9)), params)
    error = measured - params.get("control_setpoint", 0.0)

    if not controller.enabled(params):
        return base_command, error, 0.0, 0.0, 0.0

    p_term, i_term, d_term = control_terms(error, integral_value, derivative_value, params)
    command = controller._apply_limits((base_command or 0.0) + p_term + i_term + d_term, params)
    return command, error, p_term, i_term, d_term


def flow_rate(commanded_actuator: float | None, params: dict, mode: str, v: float | None, dt: float) -> float:
    state = SimulationState(x=0.0, s=0.0, p=0.0, v=max(v or params.get("V_working", 1.0), 1e-9))
    inputs = build_actuator_policy(dict(params, culture_mode=mode)).resolve(state, commanded_actuator, params, dt)
    return inputs.flow


def dilution_rate(commanded_actuator: float | None, params: dict, mode: str, v: float | None, dt: float) -> float:
    state = SimulationState(x=0.0, s=0.0, p=0.0, v=max(v or params.get("V_working", 1.0), 1e-9))
    inputs = build_actuator_policy(dict(params, culture_mode=mode)).resolve(state, commanded_actuator, params, dt)
    return inputs.dilution


def simulate(params: dict) -> dict:
    dt = params["dt"]
    t_final = params["t_final"]
    mode = params.get("culture_mode", "batch")

    state = clamp_state(
        SimulationState(
            x=params["X0"],
            s=params["S0"],
            p=params["P0"],
            v=max(params.get("V_working", 1.0), 1e-9),
        )
    )

    kinetics = build_kinetics(params)
    measurement = build_measurement(params)
    reactor = build_reactor_model(params)
    actuator_policy = build_actuator_policy(params)
    controller = build_controller(params)
    base_command = actuator_policy.base_command(params)
    measured_initial = measurement.value(state, params)
    memory = controller.initialize(state, measured_initial, params)

    if controller.timing(params) == "post_step":
        initial_telemetry = ControlTelemetry(
            command=base_command,
            error=measured_initial - params.get("control_setpoint", 0.0),
            p_term=0.0,
            i_term=0.0,
            d_term=0.0,
        )
    else:
        initial_telemetry, memory = controller.advance_pre_step(measured_initial, 0.0, memory, params, base_command)

    initial_inputs = actuator_policy.resolve(state, initial_telemetry.command, params, dt)
    initial_snapshot = reactor.evaluate(state, initial_inputs, kinetics, params)

    times = [0.0]
    biomass = [state.x]
    substrate = [state.s]
    product = [state.p]
    mu_values = [initial_snapshot.mu]
    qp_values = [initial_snapshot.qp]
    growth_rates = [initial_snapshot.rates.x]
    substrate_rates = [initial_snapshot.rates.s]
    product_rates = [initial_snapshot.rates.p]
    volumes = [state.v]
    flow_rates = [initial_inputs.flow]
    dilution_rates = [initial_inputs.dilution]
    controlled_values = [measured_initial]
    setpoints = [params.get("control_setpoint", 0.0)]
    actuator_values = [initial_inputs.actuator_value if mode != "batch" else 0.0]
    errors = [initial_telemetry.error if mode != "batch" else 0.0]
    p_terms = [initial_telemetry.p_term]
    i_terms = [initial_telemetry.i_term]
    d_terms = [initial_telemetry.d_term]

    depletion_time = None
    n_steps = int(math.ceil(t_final / dt))
    active_command = initial_telemetry.command

    for step in range(1, n_steps + 1):
        current_time = min(step * dt, t_final)
        step_dt = current_time - times[-1]

        if controller.timing(params) == "pre_step":
            measured_now = measurement.value(state, params)
            telemetry, memory = controller.advance_pre_step(measured_now, step_dt, memory, params, base_command)
            active_command = telemetry.command
            active_terms = telemetry
        else:
            active_terms = ControlTelemetry(
                command=active_command,
                error=errors[-1],
                p_term=p_terms[-1],
                i_term=i_terms[-1],
                d_term=d_terms[-1],
            )

        inputs = actuator_policy.resolve(state, active_command, params, step_dt)
        state, diagnostics = rk4_step(state, params, step_dt, kinetics, reactor, inputs)
        log_inputs = inputs

        if controller.timing(params) == "post_step":
            measured_next = measurement.value(state, params)
            telemetry, memory = controller.advance_post_step(measured_next, step_dt, memory, params, base_command)
            active_command = telemetry.command
            active_terms = telemetry
            log_inputs = actuator_policy.resolve(state, active_command, params, step_dt)

        times.append(current_time)
        biomass.append(state.x)
        substrate.append(state.s)
        product.append(state.p)
        mu_values.append(diagnostics["mu"])
        qp_values.append(diagnostics["qp"])
        growth_rates.append(diagnostics["dXdt"])
        substrate_rates.append(diagnostics["dSdt"])
        product_rates.append(diagnostics["dPdt"])
        volumes.append(state.v)
        flow_rates.append(log_inputs.flow if mode != "batch" else 0.0)
        dilution_rates.append(log_inputs.dilution if mode != "batch" else 0.0)

        measured_value = measurement.value(state, params)
        controlled_values.append(measured_value)
        setpoints.append(params.get("control_setpoint", 0.0))
        actuator_values.append(log_inputs.actuator_value if mode != "batch" else 0.0)
        errors.append(measured_value - setpoints[-1] if mode != "batch" else 0.0)
        p_terms.append(active_terms.p_term)
        i_terms.append(active_terms.i_term)
        d_terms.append(active_terms.d_term)

        if depletion_time is None and state.s <= max(0.02 * params["S0"], 0.05):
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
