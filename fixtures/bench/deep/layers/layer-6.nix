{ config, lib, pkgs, ... }: {
  imports = [ ./layer-5.nix ];
  services.bench = [ { name = "layer-6"; port = 9006; } ];
  environment.etc."bench-layer-6".text = "layer 6";
}
