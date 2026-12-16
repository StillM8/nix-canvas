{ config, lib, pkgs, ... }: {
  imports = [ ./layer-3.nix ];
  services.bench = [ { name = "layer-4"; port = 9004; } ];
  environment.etc."bench-layer-4".text = "layer 4";
}
