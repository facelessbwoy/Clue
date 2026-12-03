/**
 * Application Bootstrap and Host orchestrator for the CLUE backend platform.
 */

import {
  asTimestamp,
  type ComponentHealth,
  type SystemHealthReport,
  type HealthStatus,
} from '@clue/shared';
import { loadConfig } from '../../core/configuration/config-loader.js';
import type { BackendConfig } from '../../core/configuration/config-schema.js';
import { Container, type IContainer } from '../../core/container/container.js';
import { createToken } from '../../core/container/registration.js';
import { EventBus, type IEventBus } from '../../core/events/event-bus.js';
import { LoggerFactory } from '../../core/logging/logger-factory.js';
import type { ILogger } from '../../core/logging/logger.js';
import { ModuleManager } from '../../core/modules/module-manager.js';
import { ModuleRegistry } from '../../core/registry/registry.js';
import { ApplicationLifecycle } from '../lifecycle/application-lifecycle.js';
import { ShutdownManager } from '../shutdown/shutdown-manager.js';
import { ProviderRuntime } from '../../providers/runtime.js';
import { providerEnvironment } from './provider-environment.js';
import { CodexResponsesGateway } from '../../codex/responses-gateway.js';

export const BackendTokens = {
  Config: createToken<BackendConfig>('BackendConfig'),
  Logger: createToken<ILogger>('ILogger'),
  EventBus: createToken<IEventBus>('IEventBus'),
  Registry: createToken<ModuleRegistry>('ModuleRegistry'),
  ModuleManager: createToken<ModuleManager>('ModuleManager'),
  Lifecycle: createToken<ApplicationLifecycle>('ApplicationLifecycle'),
  ShutdownManager: createToken<ShutdownManager>('ShutdownManager'),
  ProviderRuntime: createToken<ProviderRuntime>('ProviderRuntime'),
} as const;

export interface ApplicationHost {
  readonly config: BackendConfig;
  readonly container: IContainer;
  readonly lifecycle: ApplicationLifecycle;
  readonly shutdownManager: ShutdownManager;
  readonly moduleManager: ModuleManager;
  readonly eventBus: IEventBus;
  readonly logger: ILogger;
  readonly providerRuntime: ProviderRuntime;
  readonly codexResponsesGateway: CodexResponsesGateway;
  start(): Promise<void>;
  stop(reason?: string): Promise<void>;
  checkHealth(): Promise<SystemHealthReport>;
}

export interface BootstrapOptions {
  configOverrides?: Partial<BackendConfig> | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  customContainer?: IContainer | undefined;
  attachProcessSignals?: boolean | undefined;
  providerDirectory?: string | undefined;
}

export function createApplicationHost(options: BootstrapOptions = {}): ApplicationHost {
  const config = loadConfig({
    overrides: options.configOverrides,
    env: options.env,
  });

  const rootLogger = LoggerFactory.create('clue-backend', config.logLevel);
  const container =
    options.customContainer ??
    new Container((failure) => {
      rootLogger.error(
        `Container disposal failure on service '${failure.token ?? 'unknown'}'`,
        failure.error,
        {
          token: failure.token,
          instanceType:
            typeof failure.instance === 'object' && failure.instance !== null
              ? failure.instance.constructor.name
              : String(failure.instance),
        }
      );
    });

  // Register foundational singletons
  container.registerInstance(BackendTokens.Config, config);
  container.registerInstance(BackendTokens.Logger, rootLogger);

  container.registerSingleton(BackendTokens.EventBus, (c) => {
    return new EventBus(c.resolve(BackendTokens.Logger));
  });

  container.registerSingleton(BackendTokens.Registry, () => {
    return new ModuleRegistry();
  });

  container.registerSingleton(BackendTokens.Lifecycle, (c) => {
    return new ApplicationLifecycle(c.resolve(BackendTokens.Logger));
  });

  container.registerSingleton(BackendTokens.ShutdownManager, (c) => {
    const lifecycle = c.resolve(BackendTokens.Lifecycle);
    const logger = c.resolve(BackendTokens.Logger);
    return new ShutdownManager(lifecycle, config.runtime.gracefulShutdownTimeoutMs, logger);
  });

  container.registerSingleton(BackendTokens.ModuleManager, (c) => {
    return new ModuleManager(
      c.resolve(BackendTokens.Registry),
      c,
      c.resolve(BackendTokens.EventBus),
      c.resolve(BackendTokens.Logger)
    );
  });

  container.registerSingleton(BackendTokens.ProviderRuntime, (c) => new ProviderRuntime({
    directory: options.providerDirectory, env: providerEnvironment(options.env), logger: c.resolve(BackendTokens.Logger),
  }));

  const lifecycle = container.resolve(BackendTokens.Lifecycle);
  const shutdownManager = container.resolve(BackendTokens.ShutdownManager);
  const moduleManager = container.resolve(BackendTokens.ModuleManager);
  const eventBus = container.resolve(BackendTokens.EventBus);
  const providerRuntime = container.resolve(BackendTokens.ProviderRuntime);
  const codexResponsesGateway = new CodexResponsesGateway({ providers: providerRuntime });

  // Register shutdown hooks:
  // ShutdownManager executes hooks in LIFO (last-in, first-out) order.
  // 1. Register container disposal FIRST so it executes LAST in LIFO.
  shutdownManager.addHook(async () => {
    rootLogger.info('Disposing DI container...');
    await container.dispose();
  });

  // 2. Register module stop SECOND so it executes FIRST in LIFO (modules stop before DI disposal).
  shutdownManager.addHook(async () => {
    rootLogger.info('Stopping modules...');
    await moduleManager.stop();
  });

  shutdownManager.addHook(async () => {
    await providerRuntime.dispose();
  });

  // Stop the gateway before provider disposal (shutdown hooks execute LIFO).
  shutdownManager.addHook(async () => {
    await codexResponsesGateway.stop();
  });

  // Attach OS process signals if requested
  if (options.attachProcessSignals) {
    const signalHandler = (sig: string) => {
      rootLogger.info(`Received OS signal ${sig}`);
      shutdownManager.shutdown(`OS Signal ${sig}`).catch((err) => {
        rootLogger.error(`Error during OS signal shutdown`, err);
      });
    };

    process.once('SIGINT', () => signalHandler('SIGINT'));
    process.once('SIGTERM', () => signalHandler('SIGTERM'));
  }

  const startTime = Date.now();

  const host: ApplicationHost = {
    config,
    container,
    lifecycle,
    shutdownManager,
    moduleManager,
    eventBus,
    logger: rootLogger,
    providerRuntime,
    codexResponsesGateway,

    async start(): Promise<void> {
      if (lifecycle.isReady()) {
        return;
      }

      try {
        lifecycle.transitionTo('initializing');
        await moduleManager.start();
        await providerRuntime.start();
        lifecycle.transitionTo('initialized');
        lifecycle.transitionTo('starting');
        lifecycle.transitionTo('running');
        rootLogger.info(`CLUE Backend ready on ${config.host}:${config.port} (${config.environment})`);
      } catch (error) {
        rootLogger.error('Failed to start application host', error);
        try {
          lifecycle.transitionTo('failed');
        } catch {
          // ignore state transition error if already failed
        }
        await shutdownManager.shutdown('Startup failure');
        throw error;
      }
    },

    async stop(reason = 'Host stop requested'): Promise<void> {
      await shutdownManager.shutdown(reason);
    },

    async checkHealth(): Promise<SystemHealthReport> {
      const state = lifecycle.getState();
      const status: HealthStatus =
        state === 'running' ? 'healthy' : state === 'stopped' ? 'unhealthy' : 'degraded';
      const ordered = moduleManager.getOrderedModules();

      const components: Record<string, ComponentHealth> = {
        backend: {
          name: 'backend.host',
          status,
          timestamp: asTimestamp(Date.now()),
        },
      };

      for (const mod of ordered) {
        const modState = moduleManager.getModuleState(mod.metadata.id);
        components[mod.metadata.id] = {
          name: mod.metadata.name,
          status: modState === 'active' ? 'healthy' : 'degraded',
          timestamp: asTimestamp(Date.now()),
        };
      }

      return {
        status,
        timestamp: asTimestamp(Date.now()),
        uptimeSeconds: Math.floor((Date.now() - startTime) / 1000),
        components,
      };
    },
  };

  return host;
}

export async function bootstrapApplication(
  options: BootstrapOptions = {}
): Promise<ApplicationHost> {
  const host = createApplicationHost(options);
  await host.start();
  return host;
}
