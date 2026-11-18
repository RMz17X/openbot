### Fixed

- Change an agent's provider by choosing a model from that provider. Before, the host refused the
  change with "Changing provider requires an atomic provider and model selection" when a client sent
  only the model, even though the model already names its provider. The host now accepts a model it
  knows with or without an explicit provider.
