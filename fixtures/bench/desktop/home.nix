{ pkgs, ... }: {
  home.username = "human";
  home.homeDirectory = "/home/human";
  home.stateVersion = "24.11";
  home.packages = with pkgs; [ bat eza ];
}
